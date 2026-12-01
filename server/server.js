// Arcanum Veritas server — serves the builder, signs players in, and hands each of them only the
// Cognitions the DM has granted. The Cognition JSON is never served as a static file.

import express from "express";
import { readFile, readdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDb, migrate } from "./db.js";
import { hashPassword, verifyPassword, newToken, tokenHash } from "./auth.js";
// The character sheet's rules engine. The same file the browser imports, so the DM's party board and
// the player's own sheet cannot disagree about a death-save DC. It is pure — no DOM, no state.
import * as rules from "../sheet/js/rules.js";
// The party's plates, for the same reason: the DM's board shows the portrait a player chose, and
// the list of which painting sits behind which plate should exist once. Pure data and four
// functions — view.js re-exports these, but view.js touches the DOM and cannot be imported here.
import * as plates from "../sheet/js/plates.js";
// The effect-target menu and the rules for one seal's granted benefit. Lifted out of view.js for
// this exact reason: the Arcanum builder is plain <script> files that cannot import a module, so it
// asks for the list over the wire and the server is what answers.
import * as targets from "../sheet/js/targets.js";
import * as conditionBook from "../sheet/js/conditions.js";
// Reading a Servant's statblock off its vault note, ported from the Grimm Companion so a Servant can
// be given its own sheet (CS-115). The Companion is plain <script> files and cannot be imported —
// the same reason `targets.js` exists — and the two copies of the reader must agree.
import * as statblock from "../sheet/js/statblock.js";
// Reading a Fight Club compendium XML. The same module sheet/tools/build-srd.mjs uses offline, so a
// class the DM imports tonight is shaped exactly like the SRD classes that shipped with the repo.
import { convert as convertCompendium, KINDS as COMPENDIUM_KINDS } from "../sheet/js/fc5e.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.PORT || 3000;
const COOKIE = "av_session";
const SESSION_DAYS = 30;
const LOCKED = "!";   // a password_hash nobody can sign in with — the DM sets a real one in the Admin tab

const INDEX = JSON.parse(await readFile(path.join(ROOT, "cognitions", "index.json"), "utf8")).cognitions;
const BY_ID = new Map(INDEX.map(c => [c.id, c]));
// The Paragon path's Devotions: one player's reading of one Cognition, with the Paragon Abilities
// written for them. One file each, in cognitions/devotions/, named <owner>_<cognition>_devotion.json
// — so adding a Devotion is adding a file, and two people writing two Devotions never touch the
// same one. Authored beside the Cognitions and served the same way: never as a static file, and
// never anyone's but their own. A file with `example: true` belongs to nobody.
const DEVOTIONS_DIR = path.join(ROOT, "cognitions", "devotions");
const DEVOTIONS = await loadDevotions();
// Custom Ignitions: a permanent technique one character owns, inherited from a Dream Item, a
// Dream-Touched Creature or an Epiphany. One file each, in ignitions/, named
// ignition_<owner>_<slug>.json — added the same way a Devotion is, and served the same way: never
// as a static file, never anyone's but their own, and only once the DM has enabled it. They are
// read-only entries, not recipes: nothing here ever loads into the Forge.
const IGNITIONS_DIR = path.join(ROOT, "ignitions");
const IGNITIONS = await loadIgnitions();

// A byte-order mark is invisible in every editor and fatal to JSON.parse, and Windows PowerShell
// writes one by default — so a Devotion saved from a shell would vanish with a baffling parse
// error. Strip it rather than blame the author.
async function readJson(file) {
  return JSON.parse((await readFile(file, "utf8")).replace(/^﻿/, ""));
}

async function loadDevotions() {
  let files = [];
  try {
    files = (await readdir(DEVOTIONS_DIR)).filter(f => f.endsWith("_devotion.json")).sort();
  } catch (e) {
    console.warn(`cognitions/devotions/ can't be read — the Paragon path will have nothing in it. ${e.message}`);
    return [];
  }
  const out = [];
  for (const file of files) {
    let d;
    try { d = await readJson(path.join(DEVOTIONS_DIR, file)); }
    catch (e) { console.warn(`devotions/${file} isn't valid JSON — skipped. ${e.message}`); continue; }
    // The file name is the id, so there is only ever one of them to keep right
    const id = file.replace(/\.json$/, "");
    const owner = d.player || (d.example ? "example" : null);
    if (!owner) { console.warn(`devotions/${file}: needs a "player", or "example": true — skipped.`); continue; }
    if (!BY_ID.has(d.cognition)) { console.warn(`devotions/${file}: unknown Cognition "${d.cognition}" — skipped.`); continue; }
    // A lint, not a rule: a name that disagrees with what's inside is a rename half-done
    if (!file.startsWith(`${owner}_`) || !file.includes(`_${d.cognition}_`))
      console.warn(`devotions/${file}: the name doesn't match ${owner} + ${d.cognition} — expected ${owner}_${d.cognition}_devotion.json.`);
    out.push({ ...d, id });
  }
  // The folder is the truth; index.json only exists so a static host can find these files at all
  try {
    const listed = ((await readJson(path.join(DEVOTIONS_DIR, "index.json"))).devotions || []).map(x => x.file);
    const missing = files.filter(f => !listed.includes(f)), extra = listed.filter(f => !files.includes(f));
    if (missing.length || extra.length)
      console.warn(`devotions/index.json is out of date — ${missing.length ? `missing ${missing.join(", ")}` : ""}${missing.length && extra.length ? "; " : ""}${extra.length ? `lists ${extra.join(", ")} which isn't there` : ""}. The server is fine; a static host would be wrong.`);
  } catch (e) { console.warn("devotions/index.json is missing or unreadable — a static host won't find the Devotions."); }
  console.log(`Loaded ${out.length} Devotion${out.length === 1 ? "" : "s"} from cognitions/devotions/.`);
  return out;
}

// The same shape as loadDevotions, for the same reasons: the folder is the truth, the file name is
// the id, and a bad file is skipped with a reason rather than taking the server down with it.
async function loadIgnitions() {
  let files = [];
  try {
    files = (await readdir(IGNITIONS_DIR)).filter(f => f.startsWith("ignition_") && f.endsWith(".json")).sort();
  } catch (e) {
    console.warn(`ignitions/ can't be read — there will be no custom Ignitions. ${e.message}`);
    return [];
  }
  const out = [];
  for (const file of files) {
    let d;
    try { d = await readJson(path.join(IGNITIONS_DIR, file)); }
    catch (e) { console.warn(`ignitions/${file} isn't valid JSON — skipped. ${e.message}`); continue; }
    const id = file.replace(/\.json$/, "");
    const owner = d.player || (d.example ? "example" : null);
    if (!owner) { console.warn(`ignitions/${file}: needs a "player", or "example": true — skipped.`); continue; }
    if (!d.name) { console.warn(`ignitions/${file}: needs a "name" — skipped.`); continue; }
    const cogs = Array.isArray(d.cognitions) ? d.cognitions : [];
    const unknown = cogs.filter(c => !BY_ID.has(c));
    if (unknown.length) { console.warn(`ignitions/${file}: unknown Cognition${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")} — skipped.`); continue; }
    // A lint, not a rule: a name that disagrees with what's inside is a rename half-done
    if (!file.startsWith(`ignition_${owner}_`))
      console.warn(`ignitions/${file}: the name doesn't match ${owner} — expected ignition_${owner}_<slug>.json.`);
    out.push({ ...d, id, cognitionNames: cogs.map(c => BY_ID.get(c).name) });
  }
  try {
    const listed = ((await readJson(path.join(IGNITIONS_DIR, "index.json"))).ignitions || []).map(x => x.file);
    const missing = files.filter(f => !listed.includes(f)), extra = listed.filter(f => !files.includes(f));
    if (missing.length || extra.length)
      console.warn(`ignitions/index.json is out of date — ${missing.length ? `missing ${missing.join(", ")}` : ""}${missing.length && extra.length ? "; " : ""}${extra.length ? `lists ${extra.join(", ")} which isn't there` : ""}. The server is fine; a static host would be wrong.`);
  } catch (e) { console.warn("ignitions/index.json is missing or unreadable — a static host won't find the custom Ignitions."); }
  console.log(`Loaded ${out.length} custom Ignition${out.length === 1 ? "" : "s"} from ignitions/.`);
  return out;
}

const devotionsOf = username => DEVOTIONS.filter(d => d.player && d.player.toLowerCase() === String(username).toLowerCase());
const DEVOTION_EXAMPLES = DEVOTIONS.filter(d => d.example);
const ignitionsOf = username => IGNITIONS.filter(i => i.player && i.player.toLowerCase() === String(username).toLowerCase());
// A player's tracker names a Cognition in free text — this is how a name finds its index entry
const BY_NAME = new Map(INDEX.flatMap(c => [[c.id, c], [c.name.toLowerCase(), c]]));
const keyOf = name => String(name || "").trim().replace(/\s+/g, " ").toLowerCase();

const db = await openDb();
await migrate(db);
await seed();

// ═══════════════════════════════════════════════════════════
//  FIRST RUN
// ═══════════════════════════════════════════════════════════
// An empty database gets the DM account and the players in seed.json with their mastered
// Cognitions. Their in-progress trackers are brought in once as well — also into a database that
// was seeded before the tracker existed. After that the database is the truth.
async function seed() {
  const dmName = (process.env.DM_USERNAME || "dm").toLowerCase();
  if (!(await db.query("SELECT 1 FROM users LIMIT 1")).rows.length) {
    const password = process.env.DM_PASSWORD || randomBytes(9).toString("base64url");
    await db.query("INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $2, $3, 'dm')",
      [dmName, "Dungeon Master", await hashPassword(password)]);
    if (!process.env.DM_PASSWORD) console.log(`DM account created — username "${dmName}", password "${password}". Change it after signing in.`);

    const { players } = JSON.parse(await readFile(path.join(ROOT, "server", "seed.json"), "utf8"));
    for (const p of players) {
      const { rows } = await db.query(
        "INSERT INTO users (username, display_name, password_hash) VALUES ($1, $2, $3) RETURNING id",
        [p.username, p.displayName, LOCKED]);
      for (const id of p.cognitions) {
        if (!BY_ID.has(id)) { console.warn(`seed: ${p.username} lists unknown cognition "${id}" — skipped`); continue; }
        await db.query("INSERT INTO user_cognitions (user_id, cognition_id) VALUES ($1, $2)", [rows[0].id, id]);
      }
    }
    console.log(`Seeded ${players.length} players. They cannot sign in until the DM sets their passwords.`);
  }
  if (!(await db.query("SELECT 1 FROM meta WHERE key = 'learning_seeded'")).rows.length) {
    const { players } = JSON.parse(await readFile(path.join(ROOT, "server", "seed.json"), "utf8"));
    for (const p of players) {
      const user = (await db.query("SELECT id FROM users WHERE username = $1", [p.username])).rows[0];
      if (!user) continue;
      const mine = await grantsOf(user.id);
      for (const [name, depth] of Object.entries(p.learning || {})) {
        if (mine.has(BY_NAME.get(keyOf(name))?.id)) continue;   // already enabled — nothing left to track
        await db.query("INSERT INTO learning (user_id, key, name, depth) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
          [user.id, keyOf(name), name, depth]);
      }
    }
    await db.query("INSERT INTO meta (key, value) VALUES ('learning_seeded', '1')");
    console.log("Learning trackers imported from seed.json.");
  }
  // Zeke already walks the path in the campaign. Open it for anyone the Devotion file writes sets
  // for, and put the Devotions they have actually mastered into their pool — the rest waits on a
  // Pilgrimage, which is exactly what Zeke's own sheet says about Nature. Everyone else starts
  // with the path closed and an empty pool.
  if (!(await db.query("SELECT 1 FROM meta WHERE key = 'paragon_pool_seeded'")).rows.length) {
    for (const username of new Set(DEVOTIONS.filter(d => d.player).map(d => d.player.toLowerCase()))) {
      const user = (await db.query("SELECT id FROM users WHERE username = $1", [username])).rows[0];
      if (!user) continue;
      await db.query("UPDATE users SET paragon = true WHERE id = $1", [user.id]);
      const mine = await grantsOf(user.id);
      const open = devotionsOf(username).filter(d => mine.has(d.cognition));
      for (const d of open)
        await db.query("INSERT INTO paragon_devotions (user_id, cognition_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
          [user.id, d.cognition]);
      console.log(`Paragon path opened for ${username} — ${open.length} of ${devotionsOf(username).length} Devotions mastered.`);
    }
    await db.query("INSERT INTO meta (key, value) VALUES ('paragon_pool_seeded', '1')");
  }
  // A way back in for a DM who lost the password: set RESET_DM_PASSWORD, redeploy, then remove it.
  if (process.env.RESET_DM_PASSWORD) {
    await db.query("UPDATE users SET password_hash = $1 WHERE role = 'dm' AND username = $2",
      [await hashPassword(process.env.RESET_DM_PASSWORD), dmName]);
    console.warn("RESET_DM_PASSWORD applied — remove that variable now.");
  }
}

// ═══════════════════════════════════════════════════════════
//  SESSIONS
// ═══════════════════════════════════════════════════════════
async function currentUser(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || "");
  if (!m) return null;
  const { rows } = await db.query(
    `SELECT u.id, u.username, u.display_name, u.role, u.char_level, u.verum_mod, u.dream_mod, u.paragon, u.grimm_id
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`, [tokenHash(m[1])]);
  return rows[0] || null;
}
function setCookie(req, res, value, maxAge) {
  res.append("Set-Cookie", `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${req.secure ? "; Secure" : ""}`);
}
async function requireUser(req, res, next) {
  req.user = await currentUser(req);
  if (!req.user) return res.status(401).json({ error: "Sign in first." });
  next();
}
function requireDm(req, res, next) {
  if (req.user.role !== "dm") return res.status(403).json({ error: "DM only." });
  next();
}
const publicUser = u => ({ id: u.id, username: u.username, displayName: u.display_name, role: u.role });

// Wrong guesses are counted per address + name; eight inside fifteen minutes and it stops listening.
const FAILS = new Map(), FAIL_MAX = 8, FAIL_WINDOW = 15 * 60 * 1000;
function throttled(key) {
  const f = FAILS.get(key);
  if (f && Date.now() - f.since > FAIL_WINDOW) FAILS.delete(key);
  return (FAILS.get(key)?.n || 0) >= FAIL_MAX;
}
function failed(key) {
  const f = FAILS.get(key) || { n: 0, since: Date.now() };
  f.n++; FAILS.set(key, f);
}
// The counter is keyed per address AND name, which is right for refusing a guesser but wrong for
// answering "is this player locked out?" — they may be locked on their phone and fine on the
// laptop. These three read and clear the name across every address that has tried it. `since` is
// the FIRST wrong guess, so a window that has run out is dropped here exactly as throttled()
// drops it.
function failsFor(username) {
  const suffix = `|${username}`, out = [];
  for (const [key, f] of [...FAILS]) {
    if (!key.endsWith(suffix)) continue;
    if (Date.now() - f.since > FAIL_WINDOW) FAILS.delete(key);
    else out.push(f);
  }
  return out;
}
// What the Admin page says about an account, and what its Unlock button is for. The worst address
// is the one that matters: it is the one being refused.
function lockState(username) {
  const worst = failsFor(username).reduce((a, f) => (f.n > a.n ? f : a), { n: 0, since: 0 });
  return {
    attempts: worst.n, max: FAIL_MAX, locked: worst.n >= FAIL_MAX,
    // When it would let them in again on its own, so the DM can decide not to bother.
    retryAt: worst.n >= FAIL_MAX ? new Date(worst.since + FAIL_WINDOW).toISOString() : null,
  };
}
function clearFails(username) {
  const suffix = `|${username}`;
  let n = 0;
  for (const key of [...FAILS.keys()]) if (key.endsWith(suffix)) { FAILS.delete(key); n++; }
  return n;
}

const USERNAME = /^[a-z0-9_-]{2,32}$/;
function badPassword(p) { return typeof p !== "string" || p.length < 8 || p.length > 200; }

// ═══════════════════════════════════════════════════════════
//  APP
// ═══════════════════════════════════════════════════════════
const app = express();
app.set("trust proxy", 1);   // Railway terminates TLS in front of us
app.disable("x-powered-by");
// 20kb is the right ceiling for almost every request here, and the few that are legitimately larger
// declare their own parser further down (SHEET_JSON, IMPORT_JSON, BUNDLE_JSON).
//
// They have to be let PAST this one to reach it. `express.json()` parses the body where it is
// mounted, so a global parser in front of a route-level one is the only parser that ever runs: a
// body over the limit was rejected with a 413 here before the route it was addressed to was even
// matched, and the larger limit downstream never applied to anything. A whole character sheet and
// every compendium import were failing on it — silently, because the test fixtures are small.
const SMALL_JSON = express.json({ limit: "20kb" });
const BRINGS_OWN_PARSER = req =>
  (req.method === "PUT" && /^\/api\/characters\/\d+$/.test(req.path)) ||
  (req.method === "POST" && /^\/api\/compendium\/import(-bundle)?$/.test(req.path)) ||
  // The initiative board carries a portrait per combatant (INIT_JSON, 4mb). Twelve of those is
  // well past 20kb, and a board that 413s mid-fight is a board nobody trusts again.
  (req.method === "PUT" && req.path === "/api/initiative") ||
  (req.method === "POST" && req.path === "/api/initiative/encounters") ||
  // A library entry carries the same portrait a board row does, by the same measure — and its
  // splash art is a whole picture, like a character's (ART_MAX).
  (req.method === "POST" && /^\/api\/initiative\/library(\/\d+)?$/.test(req.path)) ||
  (req.method === "PUT" && /^\/api\/initiative\/library\/\d+\/art$/.test(req.path)) ||
  // A character's splash art for the room's screen — one picture, not a thumbnail (ART_MAX).
  (req.method === "PUT" && /^\/api\/characters\/\d+\/art$/.test(req.path)) ||
  // One picture going into the gallery, by the same measure.
  (req.method === "POST" && req.path === "/api/gallery");
app.use((req, res, next) => (BRINGS_OWN_PARSER(req) ? next() : SMALL_JSON(req, res, next)));
app.use("/api", (req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

// The Grimm an account effectively holds. The DM's assignment is the answer; for an account with
// none, the old join stands in — the account name against the Grimm's `short` — so a party that
// predates users.grimm_id reads correctly until the DM has been round it.
//
// ⚠️ The fallback never hands back a Grimm somebody else is ASSIGNED. Without that guard, moving a
// Grimm to its real holder leaves the account whose NAME still spells it reading the same Grimm,
// and two players hold one Grimm — which is exactly the confusion the column was added to end.
// Resolved here and not in the browser, because only the server can see the other seven accounts.
async function effectiveGrimmId(user) {
  if (user.grimm_id) return user.grimm_id;
  const name = String(user.username || "").toLowerCase();
  const g = GRIMM_DATA.grimms.find(x => String(x.short || "").toLowerCase() === name);
  if (!g) return null;
  const held = await db.query("SELECT 1 FROM users WHERE grimm_id = $1 AND id <> $2", [g.id, user.id]);
  return held.rows.length ? null : g.id;
}

// ── Signing in and out ─────────────────────────────────────
app.get("/api/me", requireUser, async (req, res) => res.json({ user: {
  ...publicUser(req.user),
  // Whether the Paragon path is open to this account — the DM's to set, in the Admin tab
  paragon: !!req.user.paragon,
  // Which Grimm this account holds — assigned by the DM, or the name match standing in for one
  // that has not been assigned yet. The sheet reads this and matches nothing itself.
  grimmId: await effectiveGrimmId(req.user),
  // Whether that was the DM's decision or the fallback still talking.
  grimmAssigned: !!req.user.grimm_id,
  sheet: { charLevel: req.user.char_level, verumMod: req.user.verum_mod, dreamMod: req.user.dream_mod },
} }));

// ═══════════════════════════════════════════════════════════
//  THE PARAGON PATH
// ═══════════════════════════════════════════════════════════
// Three things make up a Paragon, and they come from three different places:
//   · whether the path is open at all, and which Devotions are in the pool — the DM's, in Admin
//   · the Paragon Abilities themselves — cognitions/devotions/<player>_<cognition>_devotion.json
//   · which up-to-three are sworn, and which one burns — the player's, kept per account
// A player is served only the sets written for them, and only for a Devotion the DM has opened.
const DEVOTIONS_SWORN = 3;

async function poolOf(userId) {
  const { rows } = await db.query("SELECT cognition_id FROM paragon_devotions WHERE user_id = $1", [userId]);
  return new Set(rows.map(r => r.cognition_id));
}
async function choiceOf(userId) {
  const { rows } = await db.query("SELECT sworn, active FROM paragon_choice WHERE user_id = $1", [userId]);
  let sworn = [];
  try { sworn = JSON.parse(rows[0]?.sworn || "[]"); } catch (e) {}
  return { sworn: Array.isArray(sworn) ? sworn : [], active: rows[0]?.active || null };
}
// A Devotion needs two things to agree: the DM opened it, and the player has mastered the
// Cognition. The abilities are a third thing, and they can lag — the path is a choice of identity
// that comes before anyone has written anything down — so a Devotion with no set yet is served as
// a stub and says so on its own card, rather than vanishing from a pool the DM can see.
async function openDevotionsOf(user) {
  const pool = await poolOf(user.id), mastered = await grantsOf(user.id);
  const mine = devotionsOf(user.username);
  return [...pool].filter(id => mastered.has(id)).map(id => {
    const d = mine.find(x => x.cognition === id);
    // A `pilgrimage` note says the Cognition isn't reachable yet. Being in the pool means it is,
    // so the note has served its purpose and would only contradict the card it sits on.
    if (d) { const { pilgrimage, ...rest } = d; return rest; }
    return { id: `${id}-unwritten`, player: user.username, cognition: id, unwritten: true,
             name: BY_ID.get(id)?.name || id, icon: BY_ID.get(id)?.icon || "◆",
             description: "", savingThrow: "—", damageType: "—", abilities: {} };
  }).sort((a, b) => (a.unwritten ? 1 : 0) - (b.unwritten ? 1 : 0) || a.name.localeCompare(b.name));
}
// Sets written for this player that they can't reach yet — the Cognition isn't mastered, or the
// DM hasn't opened it. Zeke's Nature was exactly this before his Pilgrimage.
async function awaitingOf(user) {
  const pool = await poolOf(user.id), mastered = await grantsOf(user.id);
  return devotionsOf(user.username)
    .filter(d => !(pool.has(d.cognition) && mastered.has(d.cognition)))
    .map(d => ({ id: d.id, cognition: d.cognition, name: d.name, description: d.description,
                 cognitionName: BY_ID.get(d.cognition)?.name || d.cognition,
                 pilgrimage: d.pilgrimage || null, source: d.source || null,
                 mastered: mastered.has(d.cognition) }));
}
// The names ride along: a Pilgrimage can reach for a Cognition the player hasn't mastered yet —
// which is exactly Zeke's Nature — and their browser was never told that one's name.
const pilgrimageRow = r => ({
  id: r.id, leaving: r.leaving, arriving: r.arriving, note: r.note, status: r.status,
  leavingName: r.leaving ? (BY_ID.get(r.leaving)?.name || r.leaving) : null,
  arrivingName: BY_ID.get(r.arriving)?.name || r.arriving,
  createdAt: r.created_at, decidedAt: r.decided_at,
});

app.get("/api/paragon", requireUser, async (req, res) => {
  const devotions = await openDevotionsOf(req.user);
  const ids = new Set(devotions.map(d => d.cognition));
  const { sworn, active } = await choiceOf(req.user.id);
  const kept = sworn.filter(id => ids.has(id)).slice(0, DEVOTIONS_SWORN);
  const { rows } = await db.query(
    "SELECT * FROM paragon_pilgrimage WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10", [req.user.id]);
  res.json({
    enabled: !!req.user.paragon,
    max: DEVOTIONS_SWORN,
    devotions,                                       // the pool, with every ability written out
    awaiting: await awaitingOf(req.user),            // written for them, not yet reachable
    sworn: kept,
    active: kept.includes(active) ? active : null,
    // Cognitions mastered but with no Devotion open — the short road a Pilgrimage can take
    reachable: [...(await grantsOf(req.user.id))].filter(id => !ids.has(id)),
    // …and the long one: the names, and only the names, of the Cognitions they haven't mastered.
    // The same list the Learning tracker suggests from, because a Pilgrimage is how Zeke's Nature
    // reaches Learn Full in the first place.
    names: INDEX.filter(c => !ids.has(c.id)).map(c => c.name).sort(),
    examples: DEVOTION_EXAMPLES,
    pilgrimage: rows.map(pilgrimageRow),
  });
});

// Swear up to three, and say which one is held in the Deeper Burn.
app.put("/api/paragon/choice", requireUser, async (req, res) => {
  if (!req.user.paragon) return res.status(403).json({ error: "The Paragon path isn't open to you." });
  const ids = new Set((await openDevotionsOf(req.user)).map(d => d.cognition));
  const asked = Array.isArray(req.body?.sworn) ? req.body.sworn.map(String) : [];
  const sworn = [...new Set(asked)].filter(id => ids.has(id));
  if (sworn.length > DEVOTIONS_SWORN)
    return res.status(400).json({ error: `Three Devotions is the limit — a Pilgrimage replaces one.` });
  const active = sworn.includes(String(req.body?.active)) ? String(req.body.active) : null;
  await db.query(
    `INSERT INTO paragon_choice (user_id, sworn, active) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET sworn = EXCLUDED.sworn, active = EXCLUDED.active, updated_at = now()`,
    [req.user.id, JSON.stringify(sworn), active]);
  res.json({ sworn, active });
});

// A Pilgrimage is notice, not a switch: the player asks, the DM answers in Admin.
app.post("/api/paragon/pilgrimage", requireUser, async (req, res) => {
  if (!req.user.paragon) return res.status(403).json({ error: "The Paragon path isn't open to you." });
  // `arriving` may be an id or the name the player typed — a Pilgrimage can reach for something
  // they haven't mastered, and their browser only ever learned that one's name.
  const asked = String(req.body?.arriving || "");
  const arriving = BY_ID.has(asked) ? asked : BY_NAME.get(keyOf(asked))?.id;
  const leaving = req.body?.leaving ? String(req.body.leaving) : null;
  if (!arriving) return res.status(404).json({ error: "No such Cognition." });
  const pool = await poolOf(req.user.id);
  if (pool.has(arriving)) return res.status(409).json({ error: `${BY_ID.get(arriving).name} is already one of your Devotions.` });
  if (leaving && !pool.has(leaving)) return res.status(400).json({ error: "That isn't one of your Devotions." });
  if ((await db.query("SELECT 1 FROM paragon_pilgrimage WHERE user_id = $1 AND status = 'asked'", [req.user.id])).rows.length)
    return res.status(409).json({ error: "You're already on a Pilgrimage — one road at a time." });
  const note = String(req.body?.note || "").trim().slice(0, 600);
  const { rows } = await db.query(
    "INSERT INTO paragon_pilgrimage (user_id, leaving, arriving, note) VALUES ($1, $2, $3, $4) RETURNING id",
    [req.user.id, leaving, arriving, note]);
  res.status(201).json({ id: rows[0].id });
});

app.delete("/api/paragon/pilgrimage/:id", requireUser, async (req, res) => {
  await db.query("DELETE FROM paragon_pilgrimage WHERE id = $1 AND user_id = $2 AND status = 'asked'",
    [parseInt(req.params.id, 10) || 0, req.user.id]);
  res.json({ ok: true });
});

// The character's numbers on the command bar — level, Verum mod, Dream mod — kept with the account
app.put("/api/sheet", requireUser, async (req, res) => {
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const { charLevel, verumMod, dreamMod } = req.body || {};
  if (!int(charLevel, 1, 20) || !int(verumMod, -2, 12) || !int(dreamMod, -2, 12))
    return res.status(400).json({ error: "Those numbers are out of range." });
  await db.query("UPDATE users SET char_level = $1, verum_mod = $2, dream_mod = $3 WHERE id = $4",
    [charLevel, verumMod, dreamMod, req.user.id]);
  res.json({ ok: true });
});

app.post("/api/login", async (req, res) => {
  const username = String(req.body?.username || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const key = `${req.ip}|${username}`;
  if (throttled(key)) return res.status(429).json({ error: "Too many attempts — wait a few minutes." });
  const { rows } = await db.query("SELECT id, username, display_name, role, password_hash FROM users WHERE username = $1", [username]);
  if (!(await verifyPassword(password, rows[0]?.password_hash))) {
    failed(key);
    return res.status(401).json({ error: "Wrong name or password." });
  }
  FAILS.delete(key);
  await db.query("DELETE FROM sessions WHERE expires_at < now()");
  const token = newToken();
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
    [tokenHash(token), rows[0].id, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString()]);
  setCookie(req, res, token, SESSION_DAYS * 86400);
  res.json({ user: publicUser(rows[0]) });
});

app.post("/api/logout", async (req, res) => {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || "");
  if (m) await db.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash(m[1])]);
  setCookie(req, res, "", 0);
  res.json({ ok: true });
});

app.post("/api/password", requireUser, async (req, res) => {
  const { current, next } = req.body || {};
  if (badPassword(next)) return res.status(400).json({ error: "A password needs at least 8 characters." });
  const { rows } = await db.query("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
  if (!(await verifyPassword(String(current || ""), rows[0].password_hash)))
    return res.status(401).json({ error: "That isn't your current password." });
  await db.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(next), req.user.id]);
  res.json({ ok: true });
});

// ── Cognitions: the DM reads everything, a player only what was granted ─────────
async function grantsOf(userId) {
  const { rows } = await db.query("SELECT cognition_id FROM user_cognitions WHERE user_id = $1", [userId]);
  return new Set(rows.map(r => r.cognition_id));
}

app.get("/api/cognitions", requireUser, async (req, res) => {
  if (req.user.role === "dm") return res.json({ cognitions: INDEX });
  const mine = await grantsOf(req.user.id);
  res.json({ cognitions: INDEX.filter(c => mine.has(c.id)) });
});

// A Cognition a player may not read answers exactly like one that doesn't exist. `ready` stays the
// global gate it always was: a granted but held-back Cognition is listed, and not yet readable.
app.get("/api/cognitions/:id", requireUser, async (req, res) => {
  const entry = BY_ID.get(req.params.id);
  const allowed = entry && (req.user.role === "dm" || (entry.ready && (await grantsOf(req.user.id)).has(entry.id)));
  if (!allowed) return res.status(404).json({ error: "No such Cognition." });
  try {
    res.type("json").send(await readFile(path.join(ROOT, "cognitions", `${entry.id}.json`)));
  } catch (e) {
    res.status(404).json({ error: "No such Cognition." });
  }
});

// ── Learning: each player keeps their own tracker. It unlocks nothing — reaching 4/4 only puts
// a reminder on the DM's Admin tab, and the DM enabling the Cognition is what opens it.
const LEARNING_MAX = 60;
app.get("/api/learning", requireUser, async (req, res) => {
  const { rows } = await db.query("SELECT name, depth FROM learning WHERE user_id = $1 ORDER BY depth DESC, name", [req.user.id]);
  res.json({ learning: rows });
});

// What the tracker's name field suggests: the names — and only the names — of the Cognitions this
// player doesn't have yet. Nothing else about them leaves the server.
app.get("/api/learning/names", requireUser, async (req, res) => {
  const mine = await grantsOf(req.user.id);
  res.json({ names: INDEX.filter(c => !mine.has(c.id)).map(c => c.name).sort() });
});

app.put("/api/learning", requireUser, async (req, res) => {
  const name = String(req.body?.name || "").trim().replace(/\s+/g, " ").slice(0, 40), key = keyOf(name);
  const depth = Number(req.body?.depth);
  if (!key) return res.status(400).json({ error: "Name the Cognition you are learning." });
  if (!Number.isInteger(depth) || depth < 0 || depth > 4) return res.status(400).json({ error: "Depth runs from 0 to 4." });
  const entry = BY_NAME.get(key);
  if (entry && (await grantsOf(req.user.id)).has(entry.id)) return res.status(409).json({ error: `You already have ${entry.name}.` });
  const has = (await db.query("SELECT key FROM learning WHERE user_id = $1", [req.user.id])).rows;
  if (!has.some(r => r.key === key) && has.length >= LEARNING_MAX) return res.status(400).json({ error: "Your tracker is full." });
  await db.query(
    `INSERT INTO learning (user_id, key, name, depth) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, key) DO UPDATE SET depth = EXCLUDED.depth, updated_at = now()`,
    [req.user.id, key, name, depth]);
  res.json({ ok: true });
});

app.delete("/api/learning/:name", requireUser, async (req, res) => {
  await db.query("DELETE FROM learning WHERE user_id = $1 AND key = $2", [req.user.id, keyOf(req.params.name)]);
  res.json({ ok: true });
});

// ── Saved seals and Eidons: private to the account, the DM included ─────────────
const SAVES_MAX = 200, SAVE_BYTES = 8000;
// The three Cognitive Arts a build can come from — the same list the saves table checks.
const SAVE_KINDS = ["seal", "eidon", "paragon"];

function cleanSave(body) {
  const name = String(body?.name || "").trim().slice(0, 60);
  const data = body?.data && typeof body.data === "object" ? JSON.stringify(body.data) : "";
  if (!name) return { error: "A saved build needs a name." };
  if (!data || data.length > SAVE_BYTES) return { error: "That build can't be saved." };
  return { name, data };
}

app.get("/api/saves", requireUser, async (req, res) => {
  const { rows } = await db.query("SELECT id, kind, name, data FROM saves WHERE user_id = $1 ORDER BY kind DESC, lower(name)", [req.user.id]);
  res.json({ saves: rows.map(r => ({ id: r.id, kind: r.kind, name: r.name, data: JSON.parse(r.data) })) });
});

app.post("/api/saves", requireUser, async (req, res) => {
  const s = cleanSave(req.body), kind = req.body?.kind;
  if (s.error) return res.status(400).json({ error: s.error });
  if (!SAVE_KINDS.includes(kind)) return res.status(400).json({ error: "That build can't be saved." });
  if ((await db.query("SELECT id FROM saves WHERE user_id = $1", [req.user.id])).rows.length >= SAVES_MAX)
    return res.status(400).json({ error: `You can keep ${SAVES_MAX} saved builds — delete one first.` });
  const { rows } = await db.query("INSERT INTO saves (user_id, kind, name, data) VALUES ($1, $2, $3, $4) RETURNING id",
    [req.user.id, kind, s.name, s.data]);
  res.status(201).json({ id: rows[0].id });
});

app.put("/api/saves/:id", requireUser, async (req, res) => {
  const s = cleanSave(req.body);
  if (s.error) return res.status(400).json({ error: s.error });
  const { rows } = await db.query("UPDATE saves SET name = $1, data = $2, updated_at = now() WHERE id = $3 AND user_id = $4 RETURNING id",
    [s.name, s.data, parseInt(req.params.id, 10) || 0, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: "No such saved build." });
  res.json({ ok: true });
});

app.delete("/api/saves/:id", requireUser, async (req, res) => {
  await db.query("DELETE FROM saves WHERE id = $1 AND user_id = $2", [parseInt(req.params.id, 10) || 0, req.user.id]);
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════
//  WHAT WAS DRAWN AT THE TABLE — the balance record
// ═══════════════════════════════════════════════════════════
// A player presses "Drew it" on the seal card and this is the row it leaves: the recipe and the
// numbers it came to, frozen (see seal_draws in db.js). It is the only writing in the app a player
// does that is nobody's rules and nobody's sheet — it is evidence, kept so that after a session the
// DM can ask which slots were spent, which Rings carry the party, which Cognitions never come out,
// and what a seal's DC and damage really were at that level rather than at today's.
//
// Nothing reads it back to the player, and nothing in the builder changes because a row exists.
// That is deliberate: the moment a log gates something, people stop pressing the button honestly.

// The game night. Sessions run past midnight, so the calendar date would split one session in two
// and file the back half under tomorrow. The night is therefore the date in the TABLE's timezone
// with a 6am boundary: everything drawn before 6am belongs to the night that began the evening
// before. GAME_TZ overrides the zone for a table that doesn't play in Juan's.
const GAME_TZ = process.env.GAME_TZ || "America/Mexico_City";
const NIGHT_BOUNDARY_HOURS = 6;
function gameNight(when = new Date()) {
  const shifted = new Date(when.getTime() - NIGHT_BOUNDARY_HOURS * 3600 * 1000);
  // en-CA gives YYYY-MM-DD, which is both what Postgres wants for a DATE and what sorts correctly.
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: GAME_TZ, year: "numeric", month: "2-digit", day: "2-digit" })
      .format(shifted);
  } catch (e) {
    return shifted.toISOString().slice(0, 10);   // an unknown zone name must not lose the row
  }
}

const DRAWS_PER_NIGHT = 400;        // a night's honest ceiling; past it something is pressing itself
const DRAW_DETAIL_BYTES = 6000;
const DRAW_RINGS = ["offensive", "supportive", "control", "creation", "utility"];
const DRAW_MANNERS = ["standard", "coven", "rite", "inscribed"];

// Everything that lands in a column is clamped or refused here; `detail` is taken as JSON and
// capped. A row that cannot be trusted is worse than no row, because it is averaged in silently.
function cleanDraw(body) {
  const txt = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
  const core = txt(body?.core, 40);
  if (!core || !BY_ID.has(core)) return { error: "That isn't a Cognition." };
  const ring = txt(body?.ring, 20).toLowerCase();
  if (!DRAW_RINGS.includes(ring)) return { error: "That isn't a Ring." };
  // `null` has to be answered before Number() sees it: Number(null) is 0, and a seal with no attack
  // roll would be recorded as one that hits on +0 — a number in a column that should be empty.
  const int = (v, lo, hi, dflt = null) => {
    if (v == null || v === "") return dflt;
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.trunc(n))) : dflt;
  };
  // The slot and the level are REFUSED rather than clamped. Every figure on the metrics page is
  // grouped or averaged by one of them, so a nonsense 99th slot quietly filed as a 9th would be a
  // seal in the evidence that nobody ever drew. The soft numbers below are clamped instead: a DC
  // out of range is still a seal that went off, and the row is worth more than the number is wrong.
  const slot = Number(body?.slot), charLevel = Number(body?.charLevel);
  if (!Number.isInteger(slot) || slot < 1 || slot > 9 ||
      !Number.isInteger(charLevel) || charLevel < 1 || charLevel > 20)
    return { error: "A draw needs its slot (1–9) and level (1–20)." };
  let detail = "{}";
  if (body?.detail && typeof body.detail === "object") {
    const s = JSON.stringify(body.detail);
    if (s.length <= DRAW_DETAIL_BYTES) detail = s;
  }
  const manner = txt(body?.manner, 20).toLowerCase();
  return {
    name: txt(body?.name, 60), core, verum: txt(body?.verum, 60), ring,
    subtype: txt(body?.subtype, 40), shape: txt(body?.shape, 20),
    manner: DRAW_MANNERS.includes(manner) ? manner : "standard",
    slot, charLevel, tier: int(body?.tier, 0, 9, 0),
    verumMod: int(body?.verumMod, -20, 20, 0), dreamMod: int(body?.dreamMod, -20, 20, 0),
    dc: int(body?.dc, 0, 60), attack: int(body?.attack, -20, 60),
    damage: txt(body?.damage, 60), damageKind: txt(body?.damageKind, 40),
    absolute: !!body?.absolute, save: txt(body?.save, 20),
    sigils: int(body?.sigils, 0, 12, 0), sigilCap: int(body?.sigilCap, 0, 12, 0),
    benefits: int(body?.benefits, 0, 12, 0), detail,
  };
}

app.post("/api/seal-draws", requireUser, async (req, res) => {
  // The record is the players'. The DM's seals are test seals — the composer hides the button for
  // them, and this is the same rule said once more where it cannot be clicked around: one DM draw
  // averaged in beside eight real ones is a figure nobody can account for a week later.
  if (req.user.role === "dm")
    return res.status(403).json({ error: "The DM's draws aren't part of the record." });
  const d = cleanDraw(req.body);
  if (d.error) return res.status(400).json({ error: d.error });
  const night = gameNight();
  const mine = await db.query(
    "SELECT count(*)::int AS n FROM seal_draws WHERE user_id = $1 AND night = $2", [req.user.id, night]);
  const n = mine.rows[0]?.n || 0;
  if (n >= DRAWS_PER_NIGHT)
    return res.status(429).json({ error: "That's as many draws as one night records." });
  // Whose character it was. The builder never asks — a player has one character at the table, and
  // asking would put a question between them and a button they press mid-combat.
  const chr = await db.query(
    "SELECT id FROM characters WHERE user_id = $1 AND archived = false ORDER BY id LIMIT 1", [req.user.id]);
  await db.query(
    `INSERT INTO seal_draws (user_id, character_id, night, name, core, verum, ring, subtype, shape,
       manner, slot, char_level, tier, verum_mod, dream_mod, dc, attack, damage, damage_kind,
       absolute, save_ability, sigils, sigil_cap, benefits, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
    [req.user.id, chr.rows[0]?.id || null, night, d.name, d.core, d.verum, d.ring, d.subtype, d.shape,
     d.manner, d.slot, d.charLevel, d.tier, d.verumMod, d.dreamMod, d.dc, d.attack, d.damage,
     d.damageKind, d.absolute, d.save, d.sigils, d.sigilCap, d.benefits, d.detail]);
  res.status(201).json({ ok: true, night, n: n + 1 });
});

// ── Custom Ignitions: written in ignitions/, enabled per player by the DM ───────
// Two things have to agree, the same two a Devotion needs: a file was written for this player, and
// the DM has switched it on. An Ignition the DM has not enabled never reaches the browser at all.
// The DM is served every one of them, each saying whose it is — they wrote them.
async function enabledIgnitionsOf(userId) {
  const { rows } = await db.query("SELECT ignition_id FROM user_ignitions WHERE user_id = $1", [userId]);
  return new Set(rows.map(r => r.ignition_id));
}

app.get("/api/ignitions", requireUser, async (req, res) => {
  if (req.user.role === "dm") return res.json({ ignitions: IGNITIONS, dm: true });
  const on = await enabledIgnitionsOf(req.user.id);
  res.json({ ignitions: ignitionsOf(req.user.username).filter(i => on.has(i.id)) });
});

// ── Grimm Companion: the Three Chains, and what the DM has switched on or off for each Grimm.
// Everyone at the table reads this; only the DM writes it.
async function grimmState() {
  const chains = (await db.query("SELECT grimm_id, chains FROM grimm_chains")).rows;
  const toggles = (await db.query("SELECT grimm_id, key, enabled FROM grimm_toggles")).rows;
  const out = {};
  for (const t of toggles) (out[t.grimm_id] = out[t.grimm_id] || {})[t.key] = !!t.enabled;
  return { chains: Object.fromEntries(chains.map(r => [r.grimm_id, r.chains])), toggles: out };
}
app.get("/api/grimms/state", requireUser, async (req, res) => res.json(await grimmState()));

// ── Grimm Companion: a player's own Servants ────────────────────────────
// Each row is that player's delta on one soul, never a copy of the statblock: `edits` is what they
// may change (a vault soul's numbers, or the whole statblock for a soul they wrote), and `state` is
// what moves at the table — HP, prepared, summoned, and the charge trackers. See db.js.
//
// A soul whose `edits` carries a `name` is the player's own; anything else is a layer on the vault's.
const GRIMM_ID = /^[a-z0-9_-]{1,40}$/;
const SOUL_KEY = /^(vault:[a-z0-9-]{1,60}|sb[a-z0-9]{1,30})$/;
const asJson = (v, fallback = {}) => { try { const o = JSON.parse(v); return o && typeof o === "object" ? o : fallback; } catch { return fallback; } };

app.get("/api/grimms/souls", requireUser, async (req, res) => {
  const { rows } = await db.query(
    "SELECT grimm_id, soul_key, edits, state, character_id, sheet_id FROM grimm_souls WHERE user_id = $1", [req.user.id]);
  const adopted = (await db.query(
    "SELECT grimm_id FROM grimm_souls_adopted WHERE user_id = $1", [req.user.id])).rows.map(r => r.grimm_id);
  const out = {};
  // `characterId` is which character this soul answers to, or null for one recorded before there
  // was anything to answer to (CS-113). The Companion ignores the field entirely — it has one
  // roster per account and always did — and the character sheet's Minions tab is the only reader.
  // A soul with its own sheet (CS-115) hands the Companion that sheet's NUMBERS, so the Companion can
  // summon it at the maximum HP and AC its sheet holds rather than the ones scraped off its note. One
  // query for all of them, never one per soul, and worked out by the same engine the sheet uses, so
  // the Companion and the sheet cannot disagree about Catrin's armour class.
  //
  // Only the soul's PERMANENT numbers travel. Current HP, prepared, on the field, Elite and form stay
  // the Companion's own (Juan, 2026-12-01: "follow the canon line").
  const sheetIds = rows.map(r => r.sheet_id).filter(Boolean);
  const sheets = {};
  if (sheetIds.length) {
    const { rows: cs } = await db.query(
      `SELECT * FROM characters WHERE id = ANY($1::int[]) AND user_id = $2 AND archived = false`,
      [sheetIds, req.user.id]);
    for (const c of cs) {
      const ch = forRules(c);
      // CR the way the sheet's own Servant card reads it: from the level for an Adventurer Soul, and
      // from the note for a soul with no class level (a Legendary Summon). The Companion uses a soul's
      // CR for Arcane Repose and the over-the-cap flag, so it must be the sheet's answer, not a guess.
      const sv = ch.servant || {};
      const cr = sv.classLevel != null ? rules.adventurerCr(c.level)
        : (Number(sv.cr) || rules.adventurerCr(c.level));
      sheets[c.id] = {
        name: c.name, level: c.level, cr: cr == null ? "" : String(cr),
        ac: rules.armorClass(ch), hp: rules.maxHp(ch), speed: rules.speed(ch),
        ...Object.fromEntries(["str", "dex", "con", "int", "wis", "cha"]
          .map(a => [a, rules.abilityScore(ch, a)])),
      };
    }
  }
  // `sheetId` is the soul's OWN sheet, when it has been given one — a different relation from
  // `characterId`, which is who it answers to. Never confuse the two; see db.js.
  for (const r of rows) (out[r.grimm_id] = out[r.grimm_id] || {})[r.soul_key] =
    { edits: asJson(r.edits), state: asJson(r.state), characterId: r.character_id ?? null,
      sheetId: r.sheet_id ?? null, sheet: r.sheet_id ? (sheets[r.sheet_id] || null) : null };
  res.json({ grimms: out, adopted });
});

// The browser hands up the whole set for one Grimm and the server makes the table match it — a
// delete has to be able to travel, and a player has one roster per Grimm, not a shared one.
// `adopt` is the first hand-up from a browser that had the roster only in localStorage; it is
// recorded so it can never run twice and re-import a stale roster from a forgotten tab.
app.put("/api/grimms/souls/:grimm", requireUser, async (req, res) => {
  const grimm = req.params.grimm;
  if (!GRIMM_ID.test(grimm)) return res.status(400).json({ error: "Not a Grimm." });
  const souls = req.body?.souls;
  if (!souls || typeof souls !== "object") return res.status(400).json({ error: "Nothing to save." });
  const keys = Object.keys(souls).filter(k => SOUL_KEY.test(k)).slice(0, 200);

  if (req.body.adopt) {
    // Checked with a SELECT rather than the INSERT's row count, because PGlite does not report one
    // — relying on it meant the very first adoption looked like a repeat and the roster was never
    // uploaded at all, while the guard row went in and made it permanent.
    const seen = await db.query(
      "SELECT 1 FROM grimm_souls_adopted WHERE user_id = $1 AND grimm_id = $2", [req.user.id, grimm]);
    // Already adopted: this is an old tab offering its copy. Keep what is in the table.
    if (seen.rows.length) return res.json({ ok: true, adopted: false });
    await db.query(
      `INSERT INTO grimm_souls_adopted (user_id, grimm_id) VALUES ($1, $2)
       ON CONFLICT (user_id, grimm_id) DO NOTHING`, [req.user.id, grimm]);
  }
  for (const k of keys) {
    const v = souls[k] || {};
    await db.query(
      `INSERT INTO grimm_souls (user_id, grimm_id, soul_key, edits, state, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (user_id, grimm_id, soul_key)
       DO UPDATE SET edits = EXCLUDED.edits, state = EXCLUDED.state, updated_at = now()`,
      [req.user.id, grimm, k, JSON.stringify(v.edits || {}), JSON.stringify(v.state || {})]);
  }
  // Rows the browser no longer has are gone — a release has to travel. But an empty set would mean
  // "delete the roster", which is far more likely to be a bug at the other end than an intention,
  // so it has to say so out loud.
  if (keys.length)
    await db.query(
      `DELETE FROM grimm_souls WHERE user_id = $1 AND grimm_id = $2
         AND NOT (soul_key = ANY($3::text[]))`, [req.user.id, grimm, keys]);
  else if (req.body.clear === true)
    await db.query("DELETE FROM grimm_souls WHERE user_id = $1 AND grimm_id = $2", [req.user.id, grimm]);
  res.json({ ok: true, saved: keys.length });
});

// Which character a soul answers to (CS-113). Its own route, and NOT part of the roster PUT above,
// for a reason worth stating: that PUT is the Companion rewriting its whole roster from a browser
// that has never heard of a character. If the link travelled with it, every sync would blank it.
// So the Companion goes on owning `edits` and `state`, the sheet owns `character_id`, and the two
// write different columns of the same row and can never undo each other.
app.put("/api/grimms/souls/:grimm/link", requireUser, async (req, res) => {
  const grimm = req.params.grimm;
  if (!GRIMM_ID.test(grimm)) return res.status(400).json({ error: "Not a Grimm." });
  const key = String(req.body?.soulKey || "");
  if (!SOUL_KEY.test(key)) return res.status(400).json({ error: "Not a soul." });

  const raw = req.body?.characterId;
  const characterId = raw == null || raw === "" ? null : parseInt(raw, 10) || 0;
  if (characterId != null) {
    const { rows } = await db.query(
      `SELECT owner_character_id FROM characters WHERE id = $1 AND user_id = $2 AND archived = false`,
      [characterId, req.user.id]);
    if (!rows.length) return res.status(400).json({ error: "That is not your character." });
    // A Servant cannot answer to a minion — and once a soul has a sheet, that sheet becomes the new
    // commander's minion, so this is the one-level rule from CS-113 arriving by a side door.
    if (rows[0].owner_character_id != null)
      return res.status(400).json({ error: "That character is a minion itself — minions do not command minions." });
  }

  // A soul with its own sheet (CS-115) carries that sheet WITH it. Its sheet is a minion of whoever
  // the soul answers to, so the two must move together — otherwise the soul answers to one character
  // while its own sheet answers to another, and the Minions tab and the roster disagree about whose
  // it is. And it cannot be set free: a Servant's sheet with no commander is not a minion of anyone,
  // which would put it on the party roster as an eighth player character.
  const cur = (await db.query(
    `SELECT sheet_id FROM grimm_souls WHERE user_id = $1 AND grimm_id = $2 AND soul_key = $3`,
    [req.user.id, grimm, key])).rows[0];
  if (!cur)
    return res.status(404).json({ error: "That soul is not on your roster — record it in the Companion first." });
  if (cur.sheet_id && characterId == null)
    return res.status(400).json({ error: "It has its own sheet — give it a new commander instead of none." });

  const { rows } = await db.query(
    `UPDATE grimm_souls SET character_id = $1, updated_at = now()
      WHERE user_id = $2 AND grimm_id = $3 AND soul_key = $4 RETURNING soul_key`,
    [characterId, req.user.id, grimm, key]);
  if (!rows.length)
    return res.status(404).json({ error: "That soul is not on your roster — record it in the Companion first." });
  if (cur.sheet_id)
    await db.query(`UPDATE characters SET owner_character_id = $1, updated_at = now()
                     WHERE id = $2 AND user_id = $3`, [characterId, cur.sheet_id, req.user.id]);
  res.json({ ok: true, soulKey: key, characterId });
});

// Give a Servant its own sheet (CS-115). The soul stops being only a Companion statblock and gains a
// real character sheet, seeded from its vault note — five of the six are ordinary 11th-level
// characters "built by the book", which the sheet already models.
//
// THE SPLIT IS CANON, and this route is where it is drawn. Gate of Caelum: "Every Servant answers the
// call at zero on anything that accumulates or counts down" — so the SHEET is the soul (class, level,
// scores, gear, max HP, AC) and the Companion keeps the summoning (prepared, on the field, current
// HP, Elite, form, charges). Nothing the Companion holds is copied here.
//
// The new sheet is a MINION of the soul's commander, which is what keeps it off the party roster,
// out of every Cast To Ally picker and off the DM's board — so the soul must answer to somebody
// first. A Servant with no commander has nobody to be a minion of.
// The seeding itself, shared by the one-soul press and the all-at-once one (CS-119). Returns
// `{ status, error }` or `{ status: 201, character }` rather than answering, so the bulk route can
// gather six answers into one.
async function seedSoulSheet(user, grimm, key) {
  const soul = (await db.query(
    `SELECT edits, character_id, sheet_id FROM grimm_souls
      WHERE user_id = $1 AND grimm_id = $2 AND soul_key = $3`, [user.id, grimm, key])).rows[0];
  if (!soul) return { status: 404, error: "That soul is not on your roster — record it in the Companion first." };
  if (soul.sheet_id) {
    // An archived sheet is still its sheet (CS-117) — restoring gives the soul back the same one.
    const kept = (await db.query(`SELECT archived FROM characters WHERE id = $1`, [soul.sheet_id])).rows[0];
    return { status: 409, error: kept?.archived
      ? "That soul's sheet is archived — restore it instead of making a second one."
      : "That soul already has a sheet." };
  }
  if (!soul.character_id)
    return { status: 400, error: "Assign it to a character first — a Servant's sheet answers to somebody." };

  const commander = (await db.query(
    `SELECT id, name, owner_character_id FROM characters
      WHERE id = $1 AND user_id = $2 AND archived = false`, [soul.character_id, user.id])).rows[0];
  if (!commander) return { status: 400, error: "The character it answers to is not one of yours." };
  // ONE LEVEL, the CS-113 rule from the other side: the sheet will be a minion of the commander, and
  // a minion cannot command minions.
  if (commander.owner_character_id != null)
    return { status: 400, error: `${commander.name} is a minion itself — minions do not command minions.` };

  const vault = key.startsWith("vault:");
  const edits = asJson(soul.edits);
  let name, text = "";
  if (vault) {
    const g = GRIMM_DATA.grimms.find(x => x.id === grimm);
    const s = (g?.servants || []).find(sv => statblock.vaultKey(sv.name) === key);
    if (!s) return { status: 404, error: "That soul's note is not in the vault any more." };
    name = s.name; text = s.text;
  } else {
    // A soul the player wrote: the Companion keeps the whole statblock in `edits`, name included.
    name = String(edits.name || "").trim();
    if (!name) return { status: 400, error: "That soul has no name to give a sheet." };
  }

  const { rows: count } = await db.query(
    `SELECT count(*)::int AS n FROM characters WHERE user_id = $1 AND archived = false`, [user.id]);
  if (count[0].n >= 24) return { status: 400, error: "That is enough characters for one account. Archive one to make room." };

  const seed = statblock.servantSeed({ name, text, edits, vault });
  const { rows: made } = await db.query(
    `INSERT INTO characters (user_id, name, level, dream, sheet, owner_character_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [user.id, seed.name.slice(0, 60), seed.level, rules.DREAM_START,
     JSON.stringify(seed.sheet), commander.id]);
  const sheetRow = made[0];

  // Claim the soul with a guarded UPDATE rather than a transaction (nothing in this server uses one):
  // `sheet_id IS NULL` means two presses cannot both win, and the UNIQUE index backs it. If the
  // other press won, the row just made is an orphan — archived, never deleted, the same bargain
  // every retirement here makes — and the answer says so rather than handing back a second sheet.
  const { rows: claimed } = await db.query(
    `UPDATE grimm_souls SET sheet_id = $1, updated_at = now()
      WHERE user_id = $2 AND grimm_id = $3 AND soul_key = $4 AND sheet_id IS NULL
      RETURNING soul_key`, [sheetRow.id, user.id, grimm, key]);
  if (!claimed.length) {
    await db.query(`UPDATE characters SET archived = true WHERE id = $1`, [sheetRow.id]);
    return { status: 409, error: "That soul was given a sheet a moment ago." };
  }

  await logEvent(sheetRow.id, user.id, "character.servant",
    { grimm, soulKey: key, commanderId: commander.id, seededFrom: vault ? "vault" : "own" });
  return { status: 201, character: publicCharacter(sheetRow) };
}

app.post("/api/grimms/souls/:grimm/:key/sheet", requireUser, async (req, res) => {
  const { grimm, key } = req.params;
  if (!GRIMM_ID.test(grimm) || !SOUL_KEY.test(key)) return res.status(400).json({ error: "Not a soul." });
  const out = await seedSoulSheet(req.user, grimm, key);
  res.status(out.status).json(out.error ? { error: out.error } : { character: out.character });
});

// Every Servant at once (CS-119 — Juan, 2026-12-01: "Can you convert all Servants into sheets?").
// One press on a commander's Minions tab. It takes:
//   · every soul already answering to THIS character that has no sheet, and
//   · every soul answering to NOBODY yet, which it assigns to this character first — on a roster
//     recorded before CS-113 that is all of them, and making the player assign six souls one at a
//     time before they could press this would defeat the press.
// It leaves alone a soul answering to another of the account's characters (that is somebody else's
// Servant), and a soul whose sheet is archived (restore that one; a second sheet would be two souls).
// The room is counted BEFORE anything is made, so it never stops half way at the 24-character limit.
app.post("/api/grimms/souls/:grimm/sheets", requireUser, async (req, res) => {
  const grimm = req.params.grimm;
  if (!GRIMM_ID.test(grimm)) return res.status(400).json({ error: "Not a Grimm." });
  const commanderId = parseInt(req.body?.characterId, 10) || 0;
  const commander = (await db.query(
    `SELECT id, name, owner_character_id FROM characters
      WHERE id = $1 AND user_id = $2 AND archived = false`, [commanderId, req.user.id])).rows[0];
  if (!commander) return res.status(400).json({ error: "That is not your character." });
  if (commander.owner_character_id != null)
    return res.status(400).json({ error: `${commander.name} is a minion itself — minions do not command minions.` });

  const { rows: todo } = await db.query(
    `SELECT soul_key, character_id FROM grimm_souls
      WHERE user_id = $1 AND grimm_id = $2 AND sheet_id IS NULL
        AND (character_id = $3 OR character_id IS NULL) ORDER BY soul_key`,
    [req.user.id, grimm, commander.id]);
  if (!todo.length) return res.json({ made: [], skipped: [] });

  const { rows: count } = await db.query(
    `SELECT count(*)::int AS n FROM characters WHERE user_id = $1 AND archived = false`, [req.user.id]);
  if (count[0].n + todo.length > 24)
    return res.status(400).json({ error: `That is ${todo.length} new sheets, and you have room for ${Math.max(0, 24 - count[0].n)}. Archive ${count[0].n + todo.length - 24} character${count[0].n + todo.length - 24 === 1 ? "" : "s"} first.` });

  const made = [], skipped = [];
  for (const s of todo) {
    if (s.character_id == null)
      await db.query(`UPDATE grimm_souls SET character_id = $1, updated_at = now()
                       WHERE user_id = $2 AND grimm_id = $3 AND soul_key = $4 AND character_id IS NULL`,
        [commander.id, req.user.id, grimm, s.soul_key]);
    const out = await seedSoulSheet(req.user, grimm, s.soul_key);
    if (out.character) made.push({ soulKey: s.soul_key, id: out.character.id, name: out.character.name });
    else skipped.push({ soulKey: s.soul_key, error: out.error });
  }
  res.status(made.length ? 201 : 200).json({ made, skipped });
});

// ── The Grimm Slots, live ───────────────────────────────────────────────
// The Companion has always kept these in its own browser, which is why the character sheet could
// show what the DM keeps but never what the player was holding. Juan asked for a tracker on the
// sheet that syncs with the Companion (2026-11-17), so this is the first piece of that live state
// to become a row. It is deliberately only this piece: the round tracker, the loadout and the
// effects stay where they are, because two pages agreeing about five numbers is a much smaller
// promise than two pages agreeing about a fight.
//
// Last write wins, exactly as the Servants do. These are numbers one player changes at their own
// table from one screen or the other, not a document two people edit at once.
const GRIMM_STAGES = ["dormant", "invoked", "chained", "awakened", "unveiled"];
// Grimm Slots.md. The Companion keeps its own copy of this because it still has to work served from
// a folder with no server at all; here it is so that the SHEET never needs one — every answer it
// draws is computed below and handed to it, rather than worked out a third time in a third place.
const GRIMM_SLOTS_BY_STAGE = { dormant: 0, invoked: 3, chained: 6, awakened: 6, unveiled: 6 };
const BLANK_LIVE = { stage: "awakened", used: 0, temp: 0, tempUsed: 0, familiar: false };

const liveDerived = r => {
  const base = GRIMM_SLOTS_BY_STAGE[r.stage] ?? 0;
  return { ...r, base, total: base + r.temp,
    left: Math.max(0, base - r.used) + Math.max(0, r.temp - r.tempUsed) };
};
const liveRow = r => ({ ...liveDerived({ stage: r.stage, used: r.used, temp: r.temp,
  tempUsed: r.temp_used, familiar: !!r.familiar }),
  // When the last rest of each kind was taken, by whichever screen took it. The Companion reads
  // these to finish its own half of a rest the sheet started — see the columns' notes in db.js.
  restedAt: r.rested_at ? new Date(r.rested_at).toISOString() : null,
  shortRestedAt: r.short_rested_at ? new Date(r.short_rested_at).toISOString() : null });

async function grimmLiveOf(userId) {
  const { rows } = await db.query(
    `SELECT grimm_id, stage, used, temp, temp_used, familiar, rested_at, short_rested_at
       FROM grimm_live WHERE user_id = $1`, [userId]);
  return Object.fromEntries(rows.map(r => [r.grimm_id, liveRow(r)]));
}
async function putLive(userId, grimm, s) {
  await db.query(
    `INSERT INTO grimm_live (user_id, grimm_id, stage, used, temp, temp_used, familiar, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (user_id, grimm_id) DO UPDATE SET
       stage = EXCLUDED.stage, used = EXCLUDED.used, temp = EXCLUDED.temp,
       temp_used = EXCLUDED.temp_used, familiar = EXCLUDED.familiar, updated_at = now()`,
    [userId, grimm, s.stage, s.used, s.temp, s.tempUsed, s.familiar]);
}

app.get("/api/grimms/live", requireUser, async (req, res) =>
  res.json({ grimms: await grimmLiveOf(req.user.id) }));

// The Companion mirroring what it holds. It sends the whole state, because it HAS the whole state
// and a partial write from a page that knows everything would only invite the two to drift.
app.put("/api/grimms/live/:grimm", requireUser, async (req, res) => {
  const grimm = req.params.grimm;
  if (!GRIMM_ID.test(grimm)) return res.status(400).json({ error: "Not a Grimm." });
  const b = req.body || {};
  if (!GRIMM_STAGES.includes(b.stage)) return res.status(400).json({ error: "Not a stage." });
  // Clamped rather than refused: these arrive from a tracker being tapped at a table, and a number
  // out of range is a bug at this end, not something to interrupt a fight over.
  const n = (v, hi = 99) => Math.max(0, Math.min(hi, Math.trunc(Number(v) || 0)));
  const s = { stage: b.stage, used: n(b.used), temp: n(b.temp), tempUsed: n(b.tempUsed),
    familiar: !!b.familiar };
  await putLive(req.user.id, grimm, s);
  res.json({ ok: true, live: liveDerived(s) });
});

// The sheet's tracker. It asks for a slot to be spent or given back and is told what the row says
// afterwards — it never computes a total of its own, so there is no third copy of the rule to go
// stale. +1 spends one, -1 restores one.
app.post("/api/grimms/live/:grimm/slots", requireUser, async (req, res) => {
  const grimm = req.params.grimm;
  if (!GRIMM_ID.test(grimm)) return res.status(400).json({ error: "Not a Grimm." });
  const delta = Math.trunc(Number(req.body?.delta));
  if (delta !== 1 && delta !== -1) return res.status(400).json({ error: "Spend one or restore one." });

  const row = (await db.query(
    "SELECT stage, used, temp, temp_used, familiar FROM grimm_live WHERE user_id = $1 AND grimm_id = $2",
    [req.user.id, grimm])).rows[0];
  // No row yet means the Companion has never been opened on this account, not that the Grimm has no
  // slots. A full, rested Grimm is the right thing to start from.
  const s = row ? liveRow(row) : liveDerived({ ...BLANK_LIVE });

  if (delta === 1) {
    if (s.familiar) return res.status(409).json({ error: "Your Grimm is in Familiar form — slot abilities are unavailable." });
    if (s.left < 1) return res.status(409).json({ error: "No Grimm Slots left. Force the Grimm in the Companion." });
    // The base slots go first and the temporary ones last, which is the Companion's own order:
    // a slot bought with Exhaustion is the one you want still standing when the others are gone.
    if (s.used < s.base) s.used++; else s.tempUsed++;
  } else {
    // And back the other way. A temporary slot is given back first only once the base ones are
    // whole, so restoring never quietly turns a forced slot into an ordinary one.
    if (s.tempUsed > 0 && s.used === 0) s.tempUsed--;
    else if (s.used > 0) s.used--;
    else return res.status(409).json({ error: "Your slots are already full." });
  }
  await putLive(req.user.id, grimm, s);
  res.json({ ok: true, live: liveDerived(s) });
});

// A Long Rest, taken on the character sheet (Juan, 2026-11-17). It restores the slots — which are
// shared, so this is the right place for them — and stamps when it happened.
//
// ⭐ What it deliberately does NOT do is the rest of a long rest. Clearing the effects, putting the
// round back to 1, each Grimm's own hook and the Servants' charges are rules that live in the
// Companion, and reimplementing any of them here would be a second copy to go wrong. The stamp is
// how the Companion is told: it reads one that is newer than the last it acted on and finishes its
// own half. The Companion stamps too when the rest is taken there, so there is one record of it
// whichever screen the player used.
// `kind` is "long" by default. A SHORT rest gives back no Grimm Slots at all — only the Servant
// charges whose own rule says a short rest refills them, which is entirely the Companion's to do.
// So a short rest writes nothing but its stamp.
app.post("/api/grimms/live/:grimm/rest", requireUser, async (req, res) => {
  const grimm = req.params.grimm;
  if (!GRIMM_ID.test(grimm)) return res.status(400).json({ error: "Not a Grimm." });
  const kind = req.body?.kind === "short" ? "short" : "long";

  const row = (await db.query(
    "SELECT stage, used, temp, temp_used, familiar FROM grimm_live WHERE user_id = $1 AND grimm_id = $2",
    [req.user.id, grimm])).rows[0];
  // The stage and Familiar form survive a rest; on a long one the slots do not. A player who has
  // never opened the Companion gets a row at its defaults rather than nothing at all — a short rest
  // needs one too, because there has to be something to stamp.
  const held = row ? liveRow(row) : BLANK_LIVE;
  await putLive(req.user.id, grimm,
    kind === "long" ? { ...held, used: 0, temp: 0, tempUsed: 0 } : held);

  const column = kind === "long" ? "rested_at" : "short_rested_at";
  const { rows } = await db.query(
    `UPDATE grimm_live SET ${column} = now() WHERE user_id = $1 AND grimm_id = $2
     RETURNING stage, used, temp, temp_used, familiar, rested_at, short_rested_at`,
    [req.user.id, grimm]);
  res.json({ ok: true, kind, live: liveRow(rows[0]) });
});

// ── The exhaustion both pages show ──────────────────────────────────────
// Juan, 2026-11-17: the Companion's **Exhaustion** and **Dream Exhaustion** and the character
// sheet's **in physical / in dream** are the same two numbers. They were kept twice, in two places,
// and only one of the two copies was wired to any rules at all — the sheet has the 0–6 ladder, the
// 0–8 Dream ladder with its roll penalties, the rest rules and the level-8 save; the Companion had
// a pair of steppers. So the character sheet is the home, and this is how the Companion reaches it.
//
// ⚠️ This writes the character's own JSON and bumps its version, exactly as the DM's board does
// (PUT /api/characters/:id/vitals). rules.js warns against writing a sheet from elsewhere, and it
// is right: a sheet open in another window is left holding a stale version and its next save is
// refused. But that warning is about writes that land four at a time every time somebody casts
// Bless. This one happens when a player forces their own Grimm or lets a Shackle Break close — a
// few times an evening, deliberately, by the same person — and the sheet re-reads itself when its
// window comes back, which closes the case that actually happens.
async function myCharacters(user, wanted) {
  const { rows } = await db.query(
    `SELECT * FROM characters WHERE user_id = $1 AND archived = false
      ORDER BY updated_at DESC, id`, [user.id]);
  // Most recently saved first, so "the one being played" is the default without anybody having to
  // say so — and the answer always names it, so a wrong guess is visible rather than silent.
  const row = rows.find(r => r.id === (parseInt(wanted, 10) || 0)) || rows[0] || null;
  return { rows, row };
}
// ⭐ `level` and `dreamMod` are here for the Grimm Companion, which has been asking the PLAYER for
// both — a stepper and a text box in its bar, kept in that browser (Juan, 2026-11-18). They are not
// cosmetic there: the level sets the proficiency bonus and so every DC the Grimm has, it is
// substituted into the ability text wherever it says "Grimm User's Level", and it decides the size
// of Gate of Caelum's roster, its Max CR and Víðarr's Blood threshold. The Dream modifier sets the
// save that closes a Shackle Break and the Reality Shift's escape DC.
//
// Both already exist and neither is the player's to set: the level is the DM's column, written only
// through `PUT /api/characters/:id/level`, and the Dream modifier is the character's own DRE score
// through the engine, modifiers and all. So they are READ from here and never written back.
function characterAnswer(rows, row) {
  const s = row ? parseSheet(row) : {};
  return {
    character: row ? { id: row.id, name: row.name } : null,
    characters: rows.map(r => ({ id: r.id, name: r.name })),
    level: row ? row.level : null,
    dreamMod: row ? rules.abilityModifier(forRules(row), "dream") : null,
    exhaustion: Math.max(0, Math.trunc(Number(s.exhaustion) || 0)),
    dreamExhaustion: rules.normalizeDreamExhaustion(s.dreamExhaustion),
    dreamMax: rules.DREAM_EXHAUSTION_MAX,
    // The fight, as the board left it on this character's own sheet (POST /api/initiative/clock
    // writes these onto every sheet at the table). Two readers: the strip at the top of every tool,
    // which says a fight is running and which round it is, and the Grimm Companion, which stopped
    // counting its own rounds once this existed. `fightId` is what tells a new fight from a round
    // going by — see the clock route.
    round: Math.max(1, Math.trunc(Number(s.round) || 1)),
    inCombat: !!s.inCombat,
    fightId: typeof s.fightId === "string" ? s.fightId : "",
  };
}

app.get("/api/me/character", requireUser, async (req, res) => {
  const { rows, row } = await myCharacters(req.user, req.query.character);
  res.json(characterAnswer(rows, row));
});

app.put("/api/me/exhaustion", requireUser, async (req, res) => {
  const { rows, row } = await myCharacters(req.user, req.body?.characterId);
  // No character yet is an ordinary answer, not an error: the Companion keeps its own numbers and
  // says where they will go once there is a sheet to put them on.
  if (!row) return res.status(404).json({ error: "You have no character yet." });

  const b = req.body || {}, next = {}, sheet = parseSheet(row), before = {};
  if (b.exhaustion !== undefined) {
    if (!int(b.exhaustion, 0, 6)) return res.status(400).json({ error: "Exhaustion is 0 to 6." });
    next.exhaustion = b.exhaustion;
  }
  if (b.dreamExhaustion !== undefined) {
    if (!int(b.dreamExhaustion, 0, rules.DREAM_EXHAUSTION_MAX))
      return res.status(400).json({ error: `Dream Exhaustion is 0 to ${rules.DREAM_EXHAUSTION_MAX}.` });
    next.dreamExhaustion = b.dreamExhaustion;
  }
  if (!Object.keys(next).length) return res.status(400).json({ error: "Nothing to set." });
  for (const k of Object.keys(next)) before[k] = sheet[k] ?? null;

  const { rows: saved } = await db.query(
    `UPDATE characters SET sheet = $1, version = version + 1, updated_at = now()
      WHERE id = $2 RETURNING *`, [JSON.stringify({ ...sheet, ...next }), row.id]);
  // Logged like any other change to the sheet, and named for where it came from: a player reading
  // their own history should be able to see that the Grimm is what cost them this.
  await logEvent(row.id, req.user.id, "exhaustion.grimm", { before, after: next },
    String(b.note || "").slice(0, 200));
  res.json(characterAnswer(rows, saved[0]));
});

// ── Admin: players and what each may read ──────────────────
const admin = express.Router();
admin.use(requireUser, requireDm);

// The DM reads and corrects a player's Servants (Juan, 2026-10-09) — the roster, the upgrades they
// have recorded and the charges they are holding. Writing one is for granting an upgrade or fixing
// a number; it is the same row the player's own sheet syncs, so do it between sessions when you can.
admin.get("/players/:id/souls", async (req, res) => {
  const { rows } = await db.query(
    "SELECT grimm_id, soul_key, edits, state, updated_at FROM grimm_souls WHERE user_id = $1 ORDER BY grimm_id, soul_key",
    [+req.params.id || 0]);
  res.json({ souls: rows.map(r => ({ grimm: r.grimm_id, key: r.soul_key, edits: asJson(r.edits), state: asJson(r.state), updated: r.updated_at })) });
});

admin.put("/players/:id/souls/:grimm/:key", async (req, res) => {
  const uid = +req.params.id || 0, { grimm, key } = req.params;
  if (!GRIMM_ID.test(grimm) || !SOUL_KEY.test(key)) return res.status(400).json({ error: "Not a soul." });
  const edits = req.body?.edits, state = req.body?.state;
  if (typeof edits !== "object" && typeof state !== "object")
    return res.status(400).json({ error: "Send edits, state, or both." });
  const cur = (await db.query(
    "SELECT edits, state FROM grimm_souls WHERE user_id = $1 AND grimm_id = $2 AND soul_key = $3",
    [uid, grimm, key])).rows[0];
  // A vault Servant exists on every sheet whether or not it has a row — a row is only the player's
  // delta on it — so the DM granting it an upgrade may be writing the first one. A soul the player
  // WROTE has no existence outside its row, so there the row must already be there.
  if (!cur && !key.startsWith("vault:"))
    return res.status(404).json({ error: "That player has no such soul." });
  await db.query(
    `INSERT INTO grimm_souls (user_id, grimm_id, soul_key, edits, state, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (user_id, grimm_id, soul_key)
     DO UPDATE SET edits = EXCLUDED.edits, state = EXCLUDED.state, updated_at = now()`,
    [uid, grimm, key,
     JSON.stringify(typeof edits === "object" && edits ? edits : asJson(cur?.edits)),
     JSON.stringify(typeof state === "object" && state ? state : asJson(cur?.state))]);
  res.json({ ok: true });
});

admin.put("/grimms/:grimm/chains", async (req, res) => {
  const chains = req.body?.chains;
  if (!/^[a-z0-9_-]{1,40}$/.test(req.params.grimm) || !Number.isInteger(chains) || chains < 0 || chains > 3)
    return res.status(400).json({ error: "A Grimm holds 0 to 3 chains." });
  await db.query(
    `INSERT INTO grimm_chains (grimm_id, chains) VALUES ($1, $2)
     ON CONFLICT (grimm_id) DO UPDATE SET chains = EXCLUDED.chains`, [req.params.grimm, chains]);
  res.json({ ok: true });
});

// Reveal or hide a Grimm's Reality Shift ("shift") or its Imperfect Shackle Break ("shackle"), or
// allow or deny one ability ("a:<id>")
admin.put("/grimms/:grimm/toggles/:key", async (req, res) => {
  const { grimm, key } = req.params;
  if (!/^[a-z0-9_-]{1,40}$/.test(grimm) || !/^(shift|shackle|a:[a-z0-9-]{1,60})$/.test(key) || typeof req.body?.enabled !== "boolean")
    return res.status(400).json({ error: "That isn't something the DM can switch." });
  await db.query(
    `INSERT INTO grimm_toggles (grimm_id, key, enabled) VALUES ($1, $2, $3)
     ON CONFLICT (grimm_id, key) DO UPDATE SET enabled = EXCLUDED.enabled`, [grimm, key, req.body.enabled]);
  res.json({ ok: true });
});

// The accounts, with everything the Admin section says about them. A function rather than only a
// route because /overview answers with this too, and a second copy of nine joins is a second copy
// to get wrong.
async function adminUsers() {
  const users = (await db.query(
    `SELECT id, username, display_name, role, paragon, grimm_id, password_hash <> '${LOCKED}' AS has_password
       FROM users ORDER BY role, display_name`)).rows;
  const grants = (await db.query("SELECT user_id, cognition_id FROM user_cognitions")).rows;
  const learning = (await db.query("SELECT user_id, key, name, depth FROM learning ORDER BY depth DESC, name")).rows;
  const opened = (await db.query("SELECT user_id, cognition_id FROM paragon_devotions")).rows;
  const choices = (await db.query("SELECT user_id, sworn, active FROM paragon_choice")).rows;
  const asked = (await db.query("SELECT * FROM paragon_pilgrimage WHERE status = 'asked' ORDER BY created_at")).rows;
  const ignOn = (await db.query("SELECT user_id, ignition_id FROM user_ignitions")).rows;
  const swornOf = id => { try { return JSON.parse(choices.find(c => c.user_id === id)?.sworn || "[]"); } catch (e) { return []; } };
  return users.map(u => ({
    ...publicUser(u), hasPassword: u.has_password, paragon: !!u.paragon,
    // The sign-in lockout as this process holds it — in memory, so it is whatever the server has
    // counted since it last started. The Account tab reads it and offers the unlock.
    lock: lockState(u.username),
    // Which Grimm the DM assigned them, or null for unassigned — the Admin page falls back to the
    // old name match when it is null, and says plainly which of the two it is looking at.
    grimmId: u.grimm_id || null,
    // Which Devotions the DM has opened, which of those the player swore, and which one burns.
    // The Paragon Abilities live in the Devotion file, so the names of the sets come from there.
    devotions: opened.filter(d => d.user_id === u.id).map(d => d.cognition_id),
    sworn: swornOf(u.id),
    burning: choices.find(c => c.user_id === u.id)?.active || null,
    devotionSets: devotionsOf(u.username).map(d => ({ cog: d.cognition, name: d.name, id: d.id })),
    pilgrimage: asked.filter(p => p.user_id === u.id).map(pilgrimageRow),
    // Custom Ignitions: which are switched on, and which have been written for them at all.
    // Same split as the Devotions above — the entries live in ignitions/, not in this page.
    ignitions: ignOn.filter(i => i.user_id === u.id).map(i => i.ignition_id),
    ignitionSets: ignitionsOf(u.username).map(i => ({
      id: i.id, name: i.name, rank: i.rank || null, cognitions: i.cognitionNames || [], source: i.source || null })),
    cognitions: grants.filter(g => g.user_id === u.id).map(g => g.cognition_id),
    // cognitionId is null for a name the index doesn't know — nothing the DM can enable yet
    learning: learning.filter(l => l.user_id === u.id).map(l => ({ name: l.name, depth: l.depth, cognitionId: BY_NAME.get(l.key)?.id || null })),
  }));
}
admin.get("/users", async (req, res) => res.json({ users: await adminUsers() }));

// Everything the Admin section needs to draw itself, in one call.
//
// It used to be five, awaited one after another as the page booted — the Cognition index, the Grimm
// state, the party board, the compendium summary and the accounts — so the page sat empty for the
// length of all five in series. They do not depend on each other, so they go together and in
// parallel. Every section still has its own endpoints for its own writes; this is only the arrival.
admin.get("/overview", async (req, res) => {
  const [users, party, grimms, compendium] = await Promise.all([
    adminUsers(),
    partyBoard(),
    grimmState(),
    db.query(`SELECT id, kind, name, source, ruleset FROM compendium_entries
               WHERE retired = false ORDER BY kind, name`).then(r => r.rows),
  ]);
  res.json({ cognitions: INDEX, users, party, grimms, compendium });
});

// ── Metrics: what the party actually drew, night by night ──
// Read from seal_draws, which only the "Drew it" button writes. Everything here is arithmetic over
// rows — no ruling, no verdict. The page says what was spent and what it came to; what that means
// for balance is the DM's call, and a tool that offered an opinion would be guessing at the fiction
// around the numbers it cannot see.
//
// Aggregated in JS rather than SQL on purpose: a night is a few hundred rows, every figure below is
// one pass over them, and the alternative is a dozen GROUP BYs that have to be kept in step with
// the same dozen in the export. One reading, two consumers.

// What a damage or healing line is worth on average: "6d8 + 5" → 32. Dice mean plus the flat tail.
// It is the only way a night's damage can be compared across different dice, and it is honest about
// being an expectation — the page labels it as one.
function diceMean(s) {
  const str = String(s || "").trim();
  if (!str) return null;
  let total = 0, saw = false;
  for (const m of str.matchAll(/(\d+)\s*d\s*(\d+)/gi)) { total += (+m[1]) * ((+m[2]) + 1) / 2; saw = true; }
  // The flat part is whatever is left once the dice are out of the way, so "6d8" can't be read as +8.
  for (const m of str.replace(/(\d+)\s*d\s*(\d+)/gi, "").matchAll(/([+-])\s*(\d+)/g)) {
    total += (m[1] === "-" ? -1 : 1) * (+m[2]); saw = true;
  }
  if (!saw) { const n = Number(str); return Number.isFinite(n) ? n : null; }
  return Math.round(total * 10) / 10;
}

// A night as it comes back out of a DATE column, which every read below asks for as `::text`.
//
// ⚠️ TWO TRAPS, both of which this has been through. It is NOT gameNight(): that one decides which
// night a moment belongs to, and putting a stored night back through it subtracts the 6am boundary
// a second time, so every night listed came out a day early and the latest one read as empty. And
// it must not trust a driver's Date either — PGlite hands a DATE back as UTC midnight while node-pg
// hands it back as LOCAL midnight, so the same row reads as two different nights depending on which
// database is behind it. Asking Postgres for the text is the only answer that is the same on both;
// the Date branch is a fallback for a query that forgot to.
function nightOf(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v || "").slice(0, 10);
}

const round1 = n => Math.round(n * 10) / 10;
const avgOf = xs => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
// Counting rows by something, commonest first. `null` keys are rows the question doesn't apply to
// (a Ring with no save, a seal with no damage) and are left out rather than counted as a kind.
function tally(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (k == null || k === "") continue;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n || String(a.key).localeCompare(String(b.key)));
}
const spread = xs => (xs.length ? { avg: avgOf(xs), min: Math.min(...xs), max: Math.max(...xs) } : null);

function drawOut(r) {
  const detail = asJson(r.detail);
  return {
    id: r.id, night: nightOf(r.night_t || r.night), at: r.at,
    userId: r.user_id, player: r.display_name || "—", character: r.character_name || null,
    name: r.name, core: r.core, coreName: BY_ID.get(r.core)?.name || r.core, verum: r.verum,
    ring: r.ring, subtype: r.subtype, shape: r.shape, manner: r.manner,
    slot: r.slot, charLevel: r.char_level, tier: r.tier,
    verumMod: r.verum_mod, dreamMod: r.dream_mod, dc: r.dc, attack: r.attack,
    damage: r.damage, damageKind: r.damage_kind, absolute: r.absolute, save: r.save_ability,
    sigils: r.sigils, sigilCap: r.sigil_cap, benefits: r.benefits,
    sigilNames: (detail.sigils || []).map(s => BY_ID.get(s?.id)?.name || s?.id).filter(Boolean),
    // How the row came in: the "Drew it" button, or a Supportive seal that logged itself when it
    // was cast at the party. Rows from before that second way have no `via` and are presses.
    via: detail.via === "cast" ? "cast" : "drew",
    expected: diceMean(r.damage), detail,
  };
}

function sealSummary(rows) {
  const dmg = rows.map(r => r.expected).filter(n => n != null);
  const dcs = rows.map(r => r.dc).filter(n => n != null);
  const byPlayer = new Map();
  for (const r of rows) {
    const k = r.userId ?? `~${r.player}`;
    if (!byPlayer.has(k)) byPlayer.set(k, { userId: r.userId, player: r.player, character: r.character, rows: [] });
    byPlayer.get(k).rows.push(r);
  }
  // Which Cognitions came out as a Sigil, counted per draw — a Cognition riding two different
  // seals in one night is two uses, which is the number "is this one ever worth taking" needs.
  const sigilUse = new Map();
  for (const r of rows) for (const s of (r.detail.sigils || [])) {
    if (s?.id) sigilUse.set(s.id, (sigilUse.get(s.id) || 0) + 1);
  }

  return {
    draws: rows.length,
    clock: rows.length ? { first: rows[0].at, last: rows[rows.length - 1].at } : null,
    slots: Array.from({ length: 9 }, (_, i) => ({
      slot: i + 1, n: rows.filter(r => r.slot === i + 1).length })),
    rings: tally(rows, r => r.ring),
    subtypes: tally(rows, r => `${r.ring}·${r.subtype}`).map(x => {
      const [ring, subtype] = String(x.key).split("·");
      const mine = rows.filter(r => r.ring === ring && r.subtype === subtype);
      return { ring, subtype, n: x.n,
        avgDc: avgOf(mine.map(r => r.dc).filter(n => n != null)),
        avgDamage: avgOf(mine.map(r => r.expected).filter(n => n != null)) };
    }),
    cores: tally(rows, r => r.core).map(x => ({ id: x.key, name: BY_ID.get(x.key)?.name || x.key, n: x.n })),
    sigilsUsed: [...sigilUse].map(([id, n]) => ({ id, name: BY_ID.get(id)?.name || id, n }))
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
    manners: tally(rows, r => r.manner),
    shapes: tally(rows, r => r.shape),
    saves: tally(rows, r => r.save),
    damageKinds: tally(rows, r => r.damageKind),
    // Sigil capacity: a slot carries slot − 1 Sigils, and Coven Drawing three more. How much of it
    // the party actually fills is the clearest sign of whether Sigils are worth the trouble.
    sigils: {
      used: rows.reduce((n, r) => n + (r.sigils || 0), 0),
      cap: rows.reduce((n, r) => n + (r.sigilCap || 0), 0),
      pct: (() => {
        const cap = rows.reduce((n, r) => n + (r.sigilCap || 0), 0);
        return cap ? Math.round(rows.reduce((n, r) => n + (r.sigils || 0), 0) / cap * 100) : null;
      })(),
    },
    numbers: {
      slot: spread(rows.map(r => r.slot)),
      level: spread(rows.map(r => r.charLevel)),
      dc: spread(dcs),
      attack: spread(rows.map(r => r.attack).filter(n => n != null)),
      damage: spread(dmg),
      verumMod: spread(rows.map(r => r.verumMod)),
    },
    absolute: rows.filter(r => r.absolute).length,
    granting: rows.filter(r => (r.benefits || 0) > 0).length,
    // How much of the night wrote itself. A night that is mostly presses is a table remembering to
    // press; one that is mostly casts is Supportive play, and the figure is worth seeing before
    // reading anything into how few seals a given player "drew".
    viaCast: rows.filter(r => r.via === "cast").length,
    players: [...byPlayer.values()].map(p => ({
      userId: p.userId, player: p.player, character: p.character, draws: p.rows.length,
      avgSlot: avgOf(p.rows.map(r => r.slot)),
      avgDc: avgOf(p.rows.map(r => r.dc).filter(n => n != null)),
      avgDamage: avgOf(p.rows.map(r => r.expected).filter(n => n != null)),
      topRing: tally(p.rows, r => r.ring)[0]?.key || null,
      topCore: tally(p.rows, r => r.core).map(x => BY_ID.get(x.key)?.name || x.key)[0] || null,
      sigilsPerSeal: avgOf(p.rows.map(r => r.sigils || 0)),
    })).sort((a, b) => b.draws - a.draws),
  };
}

const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
// `night_t` is the night as Postgres spells it, under its own name rather than shadowing `night`:
// two columns of one name in one SELECT leave which one survives up to the driver. See nightOf.
const DRAW_COLS = `d.*, d.night::text AS night_t, u.display_name, c.name AS character_name`;
const DRAW_FROM = `FROM seal_draws d
  LEFT JOIN users u ON u.id = d.user_id
  LEFT JOIN characters c ON c.id = d.character_id`;

async function drawsOf(night) {
  const { rows } = night
    ? await db.query(`SELECT ${DRAW_COLS} ${DRAW_FROM} WHERE d.night = $1 ORDER BY d.id`, [night])
    : await db.query(`SELECT ${DRAW_COLS} ${DRAW_FROM} ORDER BY d.id`);
  return rows.map(drawOut);
}
async function nightsList() {
  const { rows } = await db.query(
    `SELECT night::text AS night, count(*)::int AS draws, count(DISTINCT user_id)::int AS players
       FROM seal_draws GROUP BY night ORDER BY night DESC`);
  return rows.map(r => ({ night: nightOf(r.night), draws: r.draws, players: r.players }));
}

// One call: the nights there are, and one night's rows and figures. `night=all` reads every night
// at once, which is how a trend across sessions is looked at; no night named means the latest one.
admin.get("/metrics", async (req, res) => {
  const nights = await nightsList();
  const asked = String(req.query.night || "");
  const all = asked === "all";
  const night = all ? null : (NIGHT.test(asked) ? asked : nights[0]?.night || gameNight());
  const rows = await drawsOf(night);
  res.json({ nights, night: all ? "all" : night, tonight: gameNight(), zone: GAME_TZ,
             rows, summary: sealSummary(rows) });
});

// The same reading as a file. JSON carries the rows and the figures together; CSV is one row per
// draw and nothing else, because a spreadsheet's own formulas are better than any summary this
// could print into it.
const CSV_COLS = [
  ["night", r => r.night], ["at", r => new Date(r.at).toISOString()], ["player", r => r.player],
  ["character", r => r.character || ""], ["seal", r => r.name], ["core", r => r.coreName],
  ["verum", r => r.verum], ["ring", r => r.ring], ["subtype", r => r.subtype],
  ["shape", r => r.shape], ["manner", r => r.manner], ["slot", r => r.slot],
  ["level", r => r.charLevel], ["tier", r => r.tier], ["verum_mod", r => r.verumMod],
  ["dream_mod", r => r.dreamMod], ["dc", r => r.dc ?? ""], ["attack", r => r.attack ?? ""],
  ["damage", r => r.damage], ["expected", r => r.expected ?? ""], ["damage_type", r => r.damageKind],
  ["absolute", r => (r.absolute ? "yes" : "")], ["save", r => r.save],
  ["sigils", r => r.sigils], ["sigil_cap", r => r.sigilCap],
  ["sigil_names", r => r.sigilNames.join("; ")], ["grants", r => r.benefits],
  ["logged", r => r.via],
];
const csvCell = v => {
  const s = String(v == null ? "" : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

admin.get("/metrics/export", async (req, res) => {
  const asked = String(req.query.night || "");
  const all = asked === "all";
  const night = all ? null : (NIGHT.test(asked) ? asked : (await nightsList())[0]?.night || gameNight());
  const rows = await drawsOf(night);
  const stamp = all ? "all-nights" : night;
  if (String(req.query.format || "json") === "csv") {
    const body = [CSV_COLS.map(c => c[0]).join(","),
      ...rows.map(r => CSV_COLS.map(c => csvCell(c[1](r))).join(","))].join("\r\n");
    res.type("text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="arcanum-draws-${stamp}.csv"`);
    return res.send("﻿" + body);   // the BOM is what makes Excel read it as UTF-8
  }
  res.set("Content-Disposition", `attachment; filename="arcanum-draws-${stamp}.json"`);
  res.json({ tool: "Arcanum Veritas — seal draws", night: all ? "all" : night, zone: GAME_TZ,
             exported: new Date().toISOString(), draws: rows.length,
             summary: sealSummary(rows), rows });
});

admin.post("/users", async (req, res) => {
  const username = String(req.body?.username || "").trim().toLowerCase();
  const displayName = String(req.body?.displayName || "").trim().slice(0, 60) || username;
  const password = req.body?.password;
  if (!USERNAME.test(username)) return res.status(400).json({ error: "Usernames are 2–32 characters: letters, digits, - and _." });
  if (password && badPassword(password)) return res.status(400).json({ error: "A password needs at least 8 characters." });
  if ((await db.query("SELECT 1 FROM users WHERE username = $1", [username])).rows.length)
    return res.status(409).json({ error: "That username is taken." });
  const { rows } = await db.query(
    `INSERT INTO users (username, display_name, password_hash) VALUES ($1, $2, $3)
     RETURNING id, username, display_name, role`,
    [username, displayName, password ? await hashPassword(password) : LOCKED]);
  const u = rows[0];
  // `id` stays for anything already reading it; `user` is what the admin page wants — it needs the
  // display name back to say who it just made, and the server is where the fallback to the username
  // is decided, so asking the browser to work it out again would be two places to get it wrong.
  res.status(201).json({
    id: u.id,
    user: { id: u.id, username: u.username, displayName: u.display_name, role: u.role },
  });
});

admin.param("id", async (req, res, next, id) => {
  const { rows } = await db.query("SELECT id, username, display_name, role FROM users WHERE id = $1", [parseInt(id, 10) || 0]);
  if (!rows[0]) return res.status(404).json({ error: "No such user." });
  req.target = rows[0];
  next();
});

admin.patch("/users/:id", async (req, res) => {
  const { displayName, password } = req.body || {};
  if (password !== undefined) {
    if (badPassword(password)) return res.status(400).json({ error: "A password needs at least 8 characters." });
    await db.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(password), req.target.id]);
    // a reset signs that user out everywhere — except the DM resetting their own
    if (req.target.id !== req.user.id) await db.query("DELETE FROM sessions WHERE user_id = $1", [req.target.id]);
  }
  if (displayName !== undefined) {
    const name = String(displayName).trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: "A name can't be empty." });
    await db.query("UPDATE users SET display_name = $1 WHERE id = $2", [name, req.target.id]);
  }
  res.json({ ok: true });
});

// ── Admin: let a locked-out player try again.
// Eight wrong passwords from one address in fifteen minutes and /api/login stops answering that
// name from it. That is the right answer to someone guessing and the wrong answer to a player who
// mistyped their way past the limit five minutes before the session, whose only way back in is to
// wait the window out. This forgets the wrong guesses on every address at once. It does not touch
// the password: if they have forgotten it, set a new one instead.
admin.post("/users/:id/unlock", async (req, res) => {
  const cleared = clearFails(req.target.username);
  res.json({ ok: true, cleared, lock: lockState(req.target.username) });
});

admin.delete("/users/:id", async (req, res) => {
  if (req.target.role === "dm") return res.status(400).json({ error: "The DM account can't be deleted." });
  await db.query("DELETE FROM users WHERE id = $1", [req.target.id]);
  res.json({ ok: true });
});

admin.put("/users/:id/cognitions/:cog", async (req, res) => {
  if (!BY_ID.has(req.params.cog)) return res.status(404).json({ error: "No such Cognition." });
  await db.query("INSERT INTO user_cognitions (user_id, cognition_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [req.target.id, req.params.cog]);
  // enabled — it leaves the player's tracker, and with it the DM's reminder
  const entry = BY_ID.get(req.params.cog);
  await db.query("DELETE FROM learning WHERE user_id = $1 AND key IN ($2, $3)", [req.target.id, entry.id, entry.name.toLowerCase()]);
  res.json({ ok: true });
});

admin.delete("/users/:id/cognitions/:cog", async (req, res) => {
  await db.query("DELETE FROM user_cognitions WHERE user_id = $1 AND cognition_id = $2", [req.target.id, req.params.cog]);
  // A Devotion can only be a mastered Cognition, so taking the Cognition away closes the Devotion
  await db.query("DELETE FROM paragon_devotions WHERE user_id = $1 AND cognition_id = $2", [req.target.id, req.params.cog]);
  await unswear(req.target.id, req.params.cog);
  res.json({ ok: true });
});

// ── Admin: which Grimm an account holds.
// Send { grimm: "<id>" } to assign, or { grimm: null } to clear it. A Grimm is held by one player
// at a time, so assigning one that is already held MOVES it and says whose it was — the alternative
// was refusing until the DM went and cleared the other end, which is two trips for one decision.
// The DM's own account holds no Grimm through this page: the DM reads all eight in Grimms.
admin.put("/users/:id/grimm", async (req, res) => {
  const grimm = req.body?.grimm == null ? null : String(req.body.grimm);
  if (grimm !== null && (!GRIMM_ID.test(grimm) || !GRIMM_DATA.grimms.some(g => g.id === grimm)))
    return res.status(404).json({ error: "No such Grimm." });
  if (grimm !== null && req.target.role === "dm")
    return res.status(400).json({ error: "The DM holds no Grimm — every one of them is already theirs to read." });

  // Who had it before, so the answer can say so rather than quietly moving it
  const previous = grimm === null ? null : (await db.query(
    "SELECT display_name FROM users WHERE grimm_id = $1 AND id <> $2", [grimm, req.target.id])).rows[0];
  if (grimm !== null) await db.query("UPDATE users SET grimm_id = NULL WHERE grimm_id = $1", [grimm]);
  await db.query("UPDATE users SET grimm_id = $1 WHERE id = $2", [grimm, req.target.id]);
  res.json({ ok: true, movedFrom: previous?.display_name || null });
});

// ── Admin: the Paragon path — who walks it, and which Devotions are open to them.
// The abilities aren't here: they're authored in cognitions/devotions/<player>_<cognition>_devotion.json.
admin.put("/users/:id/paragon", async (req, res) => {
  if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "Set the path on or off." });
  await db.query("UPDATE users SET paragon = $1 WHERE id = $2", [req.body.enabled, req.target.id]);
  res.json({ ok: true });
});

// Open a Devotion. Only a Cognition this player has mastered — the rule the pool exists to keep.
admin.put("/users/:id/devotions/:cog", async (req, res) => {
  const cog = req.params.cog;
  if (!BY_ID.has(cog)) return res.status(404).json({ error: "No such Cognition." });
  if (!(await grantsOf(req.target.id)).has(cog))
    return res.status(400).json({ error: `${req.target.display_name} hasn't mastered ${BY_ID.get(cog).name} — grant it first.` });
  await db.query("INSERT INTO paragon_devotions (user_id, cognition_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [req.target.id, cog]);
  res.json({ ok: true });
});

admin.delete("/users/:id/devotions/:cog", async (req, res) => {
  await db.query("DELETE FROM paragon_devotions WHERE user_id = $1 AND cognition_id = $2", [req.target.id, req.params.cog]);
  await unswear(req.target.id, req.params.cog);
  res.json({ ok: true });
});

// ── Admin: custom Ignitions — which of the ones written for a player are switched on.
// The entries aren't here: they're authored in ignitions/ignition_<player>_<slug>.json. The server
// only ever enables one for the player whose name is inside the file, so a mis-click in a stale
// page can't hand Rory's Ignition to Khaled.
admin.put("/users/:id/ignitions/:ign", async (req, res) => {
  const ign = IGNITIONS.find(i => i.id === req.params.ign);
  if (!ign) return res.status(404).json({ error: "No such Ignition." });
  if (!ign.player || ign.player.toLowerCase() !== req.target.username.toLowerCase())
    return res.status(400).json({ error: `“${ign.name}” was written for ${ign.player || "nobody"}, not ${req.target.display_name}.` });
  await db.query("INSERT INTO user_ignitions (user_id, ignition_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [req.target.id, ign.id]);
  res.json({ ok: true });
});

admin.delete("/users/:id/ignitions/:ign", async (req, res) => {
  await db.query("DELETE FROM user_ignitions WHERE user_id = $1 AND ignition_id = $2", [req.target.id, req.params.ign]);
  res.json({ ok: true });
});

// A Devotion taken away is unsworn too, and puts out the Burn if it was the one alight.
async function unswear(userId, cog) {
  const { sworn, active } = await choiceOf(userId);
  if (!sworn.includes(cog)) return;
  const kept = sworn.filter(id => id !== cog);
  await db.query("UPDATE paragon_choice SET sworn = $1, active = $2, updated_at = now() WHERE user_id = $3",
    [JSON.stringify(kept), active === cog ? null : active, userId]);
}

// Pilgrimages waiting on an answer, newest first — the advance notice the rule asks for.
admin.get("/pilgrimages", async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.*, u.display_name, u.username FROM paragon_pilgrimage p JOIN users u ON u.id = p.user_id
      ORDER BY (p.status = 'asked') DESC, p.created_at DESC LIMIT 60`);
  res.json({ pilgrimages: rows.map(r => ({ ...pilgrimageRow(r), userId: r.user_id, displayName: r.display_name, username: r.username })) });
});

// Walked: the old Devotion leaves and the new one takes its place, in one step.
admin.put("/pilgrimages/:id", async (req, res) => {
  const status = String(req.body?.status || "");
  if (!["walked", "declined"].includes(status)) return res.status(400).json({ error: "A Pilgrimage is walked or declined." });
  const { rows } = await db.query("SELECT * FROM paragon_pilgrimage WHERE id = $1", [parseInt(req.params.id, 10) || 0]);
  const p = rows[0];
  if (!p) return res.status(404).json({ error: "No such Pilgrimage." });
  if (p.status !== "asked") return res.status(409).json({ error: "That Pilgrimage is already answered." });
  if (status === "walked") {
    if (!(await grantsOf(p.user_id)).has(p.arriving))
      return res.status(400).json({ error: `${BY_ID.get(p.arriving)?.name || p.arriving} isn't mastered yet — grant it first, then let the Pilgrimage finish.` });
    if (p.leaving) {
      await db.query("DELETE FROM paragon_devotions WHERE user_id = $1 AND cognition_id = $2", [p.user_id, p.leaving]);
      await unswear(p.user_id, p.leaving);
    }
    await db.query("INSERT INTO paragon_devotions (user_id, cognition_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [p.user_id, p.arriving]);
  }
  await db.query("UPDATE paragon_pilgrimage SET status = $1, decided_at = now() WHERE id = $2", [status, p.id]);
  res.json({ ok: true });
});

// ── The World Map: where a place actually sits ─────────────
// map/locations.json holds the gazetteer's eyeball estimates, transcribed from an older render of
// the world. The art this section serves is not that render — it draws Vestur about half again as
// wide and sets Austur further west — so most of those coordinates put a pin in open water. The DM
// drags each one where it belongs and the row written here is the truth from then on.
// The seed lives in server/, NOT in map/, and that is deliberate. An exact route plus a static
// mount over the same folder is the shape of the hole already logged against the Grimm book:
// /grimms//js/data.js and eight other spellings miss the exact route and reach the folder handler,
// which hands back the unfiltered file. Keeping this file outside every served directory closes
// that off by construction rather than by out-guessing the URL parser.
const MAP_FILE = path.join(ROOT, "server", "map-locations.json");
const MAP_SEED = JSON.parse(await readFile(MAP_FILE, "utf8"));
const MAP_BY_ID = new Map(MAP_SEED.locations.map(l => [l.id, l]));

// A row overrides the seed field by field: NULL means "whatever the file says". That is what lets
// the DM rewrite one description without forking the other five columns, and what lets a re-seed
// still flow through everything they have not touched. A `custom` row has no file behind it, so
// there the row is simply the whole truth.
const OVERRIDE = ["name", "nation", "kind", "terrain", "note"];

function effective(seed, row) {
  const base = seed || {};
  const out = {
    id: base.id || (row && row.id),
    name: base.name || "", nation: base.nation || "free", kind: base.kind || "poi",
    terrain: base.terrain || "open", note: base.note || "",
    secret: !!base.secret,
    x: base.x, y: base.y,
    placed: false, revealed: false, custom: false,
  };
  if (base.vault) out.vault = base.vault;
  if (row) {
    for (const f of OVERRIDE) if (row[f] !== null && row[f] !== undefined) out[f] = row[f];
    if (row.secret !== null && row.secret !== undefined) out.secret = row.secret;
    out.x = Number(row.x); out.y = Number(row.y);
    out.placed = row.placed; out.revealed = row.revealed; out.custom = row.custom;
  }
  return out;
}

async function mapLocationsFor(user, { includeArchived = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM map_locations${includeArchived ? "" : " WHERE NOT archived"}`);
  const byId = new Map(rows.map(r => [r.id, r]));
  const dm = user.role === "dm";
  const out = [];
  const take = l => {
    // A secret place is withheld outright rather than sent and hidden in the page — the same
    // bargain the Grimm book makes with an unrevealed Reality Shift. Hiding it client-side would
    // leave it one View Source away.
    if (l.secret && !dm && !l.revealed) return;
    out.push(l);
  };
  for (const seed of MAP_SEED.locations) {
    const row = byId.get(seed.id);
    byId.delete(seed.id);
    if (row && row.archived && !includeArchived) continue;
    take(effective(seed, row));
  }
  // Whatever is left has no seed behind it: places the DM added. A row whose seed entry was later
  // removed from the file lands here too, which is the right outcome — it keeps working.
  for (const row of byId.values()) take(effective(null, row));
  return out;
}

const SLUG = /^[a-z0-9-]{1,48}$/;
// Note the null check: JSON.stringify writes NaN as null, and Number(null) is 0, so a client that
// lost track of where it was pointing would otherwise land a place on the northwest corner.
const given = v => v !== null && v !== undefined && v !== "";
const onMap = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 100 && y >= 0 && y <= 48;
const slugOrNull = v => { const s = String(v ?? "").trim().toLowerCase(); return SLUG.test(s) ? s : null; };
const textOrNull = (v, max) => { const s = String(v ?? "").trim(); return s ? s.slice(0, max) : null; };

// Ids are made from the name so a glance at the database still reads like a map. A collision with
// the seed or with another custom place takes a numeric tail rather than silently overwriting.
async function freeId(name) {
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "place";
  const { rows } = await db.query("SELECT id FROM map_locations WHERE id = $1 OR id LIKE $2", [stem, stem + "-%"]);
  const taken = new Set([...rows.map(r => r.id), ...MAP_BY_ID.keys()]);
  if (!taken.has(stem)) return stem;
  for (let n = 2; n < 999; n++) if (!taken.has(`${stem}-${n}`)) return `${stem}-${n}`;
  return `${stem}-${Date.now().toString(36)}`;
}

async function writeRow(cur) {
  const { rows } = await db.query(
    `INSERT INTO map_locations (id, x, y, placed, revealed, name, nation, kind, terrain, note, secret, custom, archived)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (id) DO UPDATE SET
       x = EXCLUDED.x, y = EXCLUDED.y, placed = EXCLUDED.placed, revealed = EXCLUDED.revealed,
       name = EXCLUDED.name, nation = EXCLUDED.nation, kind = EXCLUDED.kind,
       terrain = EXCLUDED.terrain, note = EXCLUDED.note, secret = EXCLUDED.secret,
       custom = EXCLUDED.custom, archived = EXCLUDED.archived, updated_at = now()
     RETURNING *`,
    [cur.id, cur.x, cur.y, cur.placed, cur.revealed, cur.name, cur.nation, cur.kind,
     cur.terrain, cur.note, cur.secret, cur.custom, cur.archived]);
  return rows[0];
}

// Answers 401 as JSON rather than redirecting: the page fetches this, and a login page parsed as
// JSON is a confusing way to be told you are signed out.
app.get("/map/locations.json", async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: "Sign in first." });
  // Open to the table since 2026-10-23 (Juan). What a player gets is decided entirely by
  // mapLocationsFor: a secret place is withheld outright until the DM reveals it, and every
  // route that writes is behind requireDm, so this is a reading room for everyone but the DM.
  res.set("Cache-Control", "no-store").json({ locations: await mapLocationsFor(user) });
});

// Everything the DM has put away, so a mis-dropped pin is recoverable rather than gone.
app.get("/api/map/archived", requireUser, requireDm, async (req, res) => {
  const { rows } = await db.query("SELECT * FROM map_locations WHERE archived ORDER BY updated_at DESC");
  res.json({ locations: rows.map(r => effective(MAP_BY_ID.get(r.id), r)) });
});

// A new place the seed never had — a point of interest, a ruin, where the party is standing tonight.
app.post("/api/map/locations", requireUser, requireDm, async (req, res) => {
  const b = req.body || {};
  const name = textOrNull(b.name, 80);
  if (!name) return res.status(400).json({ error: "Give it a name." });
  if (!given(b.x) || !given(b.y)) return res.status(400).json({ error: "Say where it goes." });
  const x = Number(b.x), y = Number(b.y);
  if (!onMap(x, y)) return res.status(400).json({ error: "That is off the map." });

  const row = await writeRow({
    id: await freeId(name), x, y, placed: true, revealed: false,
    name,
    nation:  slugOrNull(b.nation) || "free",
    kind:    slugOrNull(b.kind) || "poi",
    terrain: b.terrain === "difficult" ? "difficult" : "open",
    note:    textOrNull(b.note, 4000),
    // Hidden unless the caller says otherwise — the default is the cautious one, because a place
    // revealed a session early cannot be un-revealed at the table.
    secret:  b.secret === undefined ? true : !!b.secret,
    custom:  true, archived: false,
  });
  res.status(201).json({ location: effective(null, row) });
});

// Editing one. The body carries only what changed; anything it leaves out is left exactly as it
// was, so rewriting a description never disturbs a coordinate and moving a pin never changes who
// can see it. Sending null for an overridable field hands it back to the seed.
app.put("/api/map/locations/:id", requireUser, requireDm, async (req, res) => {
  const id = req.params.id;
  const seed = MAP_BY_ID.get(id);
  const existing = (await db.query("SELECT * FROM map_locations WHERE id = $1", [id])).rows[0];
  if (!seed && !existing) return res.status(404).json({ error: "No such place." });

  const cur = existing || {
    id, x: seed.x, y: seed.y, placed: false, revealed: false,
    name: null, nation: null, kind: null, terrain: null, note: null, secret: null,
    custom: false, archived: false,
  };
  const b = req.body || {};
  let touched = false;

  if (b.x !== undefined || b.y !== undefined) {
    if (!given(b.x) || !given(b.y)) return res.status(400).json({ error: "Send both x and y." });
    const x = Number(b.x), y = Number(b.y);
    if (!onMap(x, y)) return res.status(400).json({ error: "That is off the map." });
    cur.x = x; cur.y = y; cur.placed = true; touched = true;
  }
  if (b.name !== undefined) {
    const n = textOrNull(b.name, 80);
    // A custom place has no seed to fall back on, so it may not be left nameless.
    if (!n && cur.custom) return res.status(400).json({ error: "Give it a name." });
    cur.name = n; touched = true;
  }
  if (b.nation  !== undefined) { cur.nation  = slugOrNull(b.nation); touched = true; }
  if (b.kind    !== undefined) { cur.kind    = slugOrNull(b.kind); touched = true; }
  if (b.terrain !== undefined) {
    cur.terrain = b.terrain === null ? null : (b.terrain === "difficult" ? "difficult" : "open");
    touched = true;
  }
  if (b.note     !== undefined) { cur.note     = textOrNull(b.note, 4000); touched = true; }
  if (b.secret   !== undefined) { cur.secret   = b.secret === null ? null : !!b.secret; touched = true; }
  if (b.revealed !== undefined) { cur.revealed = !!b.revealed; touched = true; }
  if (b.archived !== undefined) { cur.archived = !!b.archived; touched = true; }

  if (!touched) return res.status(400).json({ error: "Nothing to change." });
  const row = await writeRow(cur);
  res.json({ location: effective(seed, row) });
});

// Undoing a placement: drop the row and the place falls back to its gazetteer estimate — and to
// every other thing the file says about it. The seed is never edited, so there is always something
// to fall back to. A place the DM added has no seed behind it and would simply cease to exist, so
// that one is refused: archiving is how a custom place leaves.
app.delete("/api/map/locations/:id", requireUser, requireDm, async (req, res) => {
  const id = req.params.id;
  const seed = MAP_BY_ID.get(id);
  const existing = (await db.query("SELECT custom, archived FROM map_locations WHERE id = $1", [id])).rows[0];
  if (!seed && !existing) return res.status(404).json({ error: "No such place." });

  if (!seed || (existing && existing.custom)) {
    // A place the DM added has no seed to fall back on, so deleting the row deletes the place.
    // That is allowed, but only from the archive — two deliberate steps, never one slip.
    if (!existing || !existing.archived)
      return res.status(400).json({ error: "This one you added, so there is no seed to fall back to. Archive it first." });
    await db.query("DELETE FROM map_locations WHERE id = $1", [id]);
    return res.json({ deleted: id });
  }

  await db.query("DELETE FROM map_locations WHERE id = $1", [id]);
  res.json({ location: effective(seed, null) });
});

// ═══════════════════════════════════════════════════════════
//  THE CHARACTER SHEET
// ═══════════════════════════════════════════════════════════
// A sheet is one `characters` row: a JSON blob the player owns, and beside it the handful of columns
// the DM owns. Everything derived — AC, the save DCs, the death-save DC the Wounds push up — is
// computed by sheet/js/rules.js, imported above, so the board the DM reads and the sheet the player
// reads can never disagree about a number.
//
// A full sheet with an inventory and a spellbook is bigger than the 20kb the global parser allows,
// so the two routes that carry one get their own.
const SHEET_JSON = express.json({ limit: "256kb" });

// The sheet a player may write is the JSON and the name. Nothing else: `level`, `dream`, `fate`, the
// four Honor/Morality sub-scores and the unspent allocations are the DM's, each with its own route.
// They are columns rather than keys inside `sheet` precisely so that a forged payload has nowhere to
// put them — the same reason a secret map pin is withheld instead of sent and hidden.
async function loadCharacter(id, user) {
  const n = parseInt(id, 10) || 0;
  const { rows } = await db.query(`SELECT * FROM characters WHERE id = $1`, [n]);
  const row = rows[0];
  if (!row) return null;
  if (row.user_id !== user.id && user.role !== "dm") return null;   // 404, not 403: the same answer
  return row;                                                        // a stranger gets for a row
}                                                                    // that does not exist

async function logEvent(characterId, actorId, action, detail = {}, note = "") {
  await db.query(
    `INSERT INTO character_events (character_id, actor_id, action, detail, note) VALUES ($1,$2,$3,$4,$5)`,
    [characterId, actorId, action, JSON.stringify(detail), String(note || "").slice(0, 2000)]);
}

// MIGRATION, 2026-11-18: Dream Exhaustion went from a 0-8 ladder to 0-6, so a sheet saved under the
// old rules can hold a 7 or an 8. Clamping on READ rather than with a one-off SQL pass means every
// consumer — the sheet, the party board, the Companion, the admin table — agrees immediately, and
// the 6 is persisted the next time that character is saved. Levels past 6 are lost, not banked.
const parseSheet = row => {
  let s;
  try { s = JSON.parse(row.sheet || "{}"); } catch { return {}; }
  if (s && typeof s === "object") {
    if (s.dreamExhaustion !== undefined)
      s.dreamExhaustion = rules.normalizeDreamExhaustion(s.dreamExhaustion);
    if (s.hollowingFractures !== undefined)
      s.hollowingFractures = Math.max(0,
        Math.min(rules.HOLLOWING_FRACTURES_TO_HOLLOW, Math.trunc(Number(s.hollowingFractures) || 0)));
  }
  return s;
};

// What the client gets: the DM's columns flattened into the shape rules.js expects, with the
// player's JSON underneath. `sheet` stays nested so a save can send it back untouched.
function publicCharacter(row) {
  return {
    id: row.id, ownerId: row.user_id, name: row.name,
    // Whose minion this sheet is, or null for a character in its own right (CS-113). The sheet's
    // own list is the only thing that reads it: a minion stays in `/api/characters` because you
    // still have to be able to open it, and this is what lets the picker group it under its
    // commander instead of listing it as an equal.
    ownerCharacterId: row.owner_character_id ?? null,
    // Whether this sheet IS a Servant (CS-115), and which soul. Present only where the query joined
    // it — the account's list, which is the one the sheet reads it from. Every other route leaves it
    // `undefined` rather than claiming `null`, so a save response can never tell the sheet that a
    // Servant has stopped being one. See `isServant` in sheet/js/view.js.
    ...(row.servant_soul_key !== undefined ? { servantSoul: row.servant_soul_key
      ? { grimmId: row.servant_grimm_id, soulKey: row.servant_soul_key } : null } : {}),
    level: row.level, dream: row.dream, fate: row.fate,
    honor: { order: row.honor_order, chaos: row.honor_chaos },
    morality: { good: row.morality_good, evil: row.morality_evil },
    unspent: { honor: row.honor_unspent, morality: row.morality_unspent },
    version: row.version, archived: row.archived,
    updatedAt: row.updated_at,
    sheet: parseSheet(row),
  };
}

// The character as rules.js wants it: the DM's columns win over anything the JSON happens to hold,
// so a stale `level` left in an old save can never beat the column the DM set.
// `granted` is what another player's seal is doing to them. It comes from its own table rather than
// the sheet, so it has to be handed in — and it MUST be, or the board's AC and the player's sheet
// disagree about the same character, which is the one thing this function exists to prevent.
function forRules(row, granted = []) {
  const s = parseSheet(row);
  return {
    ...rules.blankCharacter(), ...s,
    abilities: { ...rules.blankCharacter().abilities, ...(s.abilities || {}), dream: row.dream },
    level: row.level, fate: row.fate,
    honor: { order: row.honor_order, chaos: row.honor_chaos },
    morality: { good: row.morality_good, evil: row.morality_evil },
    granted,
  };
}

// The condensed line the DM's party board reads: what matters mid-combat and nothing else. Computed
// here rather than in the browser so every card agrees, and so no part of a player's private notes
// rides along with it.
function partyCard(row, displayName, granted = []) {
  const ch = forRules(row, granted);
  const injuries = Array.isArray(ch.injuries) ? ch.injuries.length : 0;
  const unhealed = Array.isArray(ch.injuries) ? ch.injuries.filter(i => i && !i.healed).length : 0;
  const de = rules.dreamExhaustion(ch.dreamExhaustion);
  return {
    // userId so a card can hand you its player's page. There was no link from a character back to
    // an account before, which is most of why the board had to be a place of its own.
    id: row.id, userId: row.user_id, name: row.name, player: displayName, level: row.level,
    // The plate and the painting behind it, both relative to `sheet/` — the board prefixes them,
    // because this is the sheet's own catalogue and it is not the board's business where it sits.
    // Resolved here rather than on the board so the two can never disagree about which is which.
    portrait: ch.portrait || "", portraitArt: plates.artUrl(ch),
    // What is SET, beside what is resolved: the admin page has to be able to tell a painting the
    // DM chose from one inherited from the plate, or "Clear" would offer to clear nothing.
    fullArt: ch.fullArt || "",
    // Whether this character has splash art waiting for their turn on the room's screen.
    art: { normal: !!row.has_art, hurt: !!row.has_hurt_art },
    pendingLevel: row.pending_level == null ? null : Number(row.pending_level),
    openUnlocks: Number(row.open_unlocks) || 0,
    classes: (Array.isArray(ch.classes) ? ch.classes : []).filter(x => x && x.name)
      .map(x => ({ name: String(x.name), level: Number(x.level) || 0, subclass: x.subclass || "" })),
    hp: ch.hp, maxHp: rules.maxHp(ch), tempHp: ch.tempHp,
    ac: rules.armorClass(ch), speed: rules.speed(ch), initiative: rules.initiative(ch),
    saveDc: rules.verumDC(ch), spellAttack: rules.sealAttackBonus(ch),
    dream: row.dream, dreamMod: rules.abilityModifier(ch, "dream"),
    passivePerception: rules.passiveScore(ch, "perception"),
    exhaustion: ch.exhaustion,
    dreamExhaustion: de.level, dreamExhaustionName: de.name, dreamPenalty: de.penalty,
    // Level 6 only: what the DM needs to see without opening the sheet — how close this character is
    // to being Hollowed, and that the save comes round again every time they go down.
    hollowing: de.hollowingSave
      ? { fractures: Math.max(0, Math.min(rules.HOLLOWING_FRACTURES_TO_HOLLOW,
            Math.trunc(Number(ch.hollowingFractures) || 0))),
          toHollow: rules.HOLLOWING_FRACTURES_TO_HOLLOW,
          dc: rules.HOLLOWING_SAVE_DC,
          bonus: rules.hollowingSave(ch).bonus }
      : null,
    wounds: ch.wounds, injuries, unhealedInjuries: unhealed,
    deathSaveDC: rules.deathSaveDC(ch.wounds, unhealed),
    concentrationFloor: rules.concentrationDC(0, ch.wounds, unhealed),
    fate: row.fate,
    unspent: { honor: row.honor_unspent, morality: row.morality_unspent },
    conditions: Array.isArray(ch.conditions) ? ch.conditions : [],
    // ── What the row opens onto ──
    // The board used to send exactly what fitted on a card. A row that expands asks four more
    // questions of the same sheet — what are their numbers, what are they carrying, where are their
    // axes, what are they still owed — and every one of them is answered here, by the same engine,
    // rather than by the DM alt-tabbing to the player's own sheet.
    prof: rules.proficiencyBonus(row.level),
    abilities: Object.fromEntries(rules.ABILITIES.map(id => [id, {
      score: rules.abilityScore(ch, id),
      mod: rules.abilityModifier(ch, id),
      save: rules.saveTotal(ch, id),
      proficient: rules.saveProficient(ch, id),
    }])),
    hitDice: (({ pool, total, used, left }) => ({ pool, total, used, left }))(rules.hitDiceState(ch)),
    // Spell slots, level by level — `{ "1": { max, used } }`, only the levels they actually have.
    // The room's screen draws these as pips beside whoever's turn it is, and the DM's board has
    // wanted them since the first fight.
    spellSlots: Object.fromEntries(Object.entries(ch.spells?.slots || {})
      .filter(([, s]) => Number(s?.max) > 0)
      .map(([l, s]) => [l, { max: Number(s.max) || 0, used: Number(s.used) || 0 }])),
    slotsReset: String(ch.spells?.slotsReset || "l").toLowerCase() === "s" ? "short" : "long",
    // The four sub-scores, their sums and the modifier each side of each axis is worth. A board that
    // showed Order 4 / Chaos 6 and left the DM to work out the +2 would be showing bookkeeping.
    honor: { order: row.honor_order, chaos: row.honor_chaos,
             total: rules.honorTotal({ order: row.honor_order, chaos: row.honor_chaos }),
             orderMod: rules.axisModifier({ order: row.honor_order, chaos: row.honor_chaos }, "order"),
             chaosMod: rules.axisModifier({ order: row.honor_order, chaos: row.honor_chaos }, "chaos") },
    morality: { good: row.morality_good, evil: row.morality_evil,
                total: rules.moralityTotal({ good: row.morality_good, evil: row.morality_evil }),
                goodMod: rules.axisModifier({ good: row.morality_good, evil: row.morality_evil }, "good"),
                evilMod: rules.axisModifier({ good: row.morality_good, evil: row.morality_evil }, "evil") },
    corruptionSave: rules.corruptionSaveModifier({
      order: row.honor_order, chaos: row.honor_chaos, good: row.morality_good, evil: row.morality_evil }),
    // The dice somebody handed them, the injuries by name, and what the DM has running on them —
    // each with the id its own control needs, so the row can take one away as well as show it.
    inspiration: rules.inspirationHeld(ch)
      .map(d => ({ id: d.id || "", die: d.die, rounds: d.rounds ?? null, why: d.why || "" })),
    injuryList: (Array.isArray(ch.injuries) ? ch.injuries : []).filter(Boolean).map((i, n) => ({
      id: i.id || "", name: i.name || `Injury ${n + 1}`, healed: !!i.healed, why: i.why || "" })),
    effects: granted.map(g => ({
      id: g.id ?? null, label: g.label, player: g.player || "", rounds: g.rounds ?? null,
      says: targets.benefitSays(g), fromDm: !g.player })),
    round: ch.round, inCombat: !!ch.inCombat,
    // Their turn, as their own sheet counts it: what they are allowed — which is not always one of
    // each, since Haste grants an Action and a Grimm may grant a second Reaction — and what they
    // have spent. The DM's board draws the same pips the player is looking at, and spends them
    // through the same `used` the sheet writes.
    turn: {
      allow: rules.turnAllowance(ch),
      used: Object.fromEntries(rules.TURN_KINDS.map(k => [k, rules.turnUsed(ch, k)])),
    },
    activeModifiers: (ch.modifiers || []).filter(m => m && m.active !== false).length,
    // What another player's seal is doing to them. Counted separately from their own modifiers
    // because the DM asking "why is their AC 21" wants to know it came from somebody else — and
    // `grantedFrom` names which seal and which caster, so the answer is on the card.
    granted: granted.length,
    grantedFrom: [...new Set(granted.map(g => `${g.label}${g.player ? ` (${g.player})` : ""}`))].join(", "),
    updatedAt: row.updated_at,
  };
}

const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const CHAR_NAME = /^.{1,60}$/;

app.get("/api/characters", requireUser, async (req, res) => {
  // `servant_*` says whether this sheet IS a Servant — derived from the soul that points at it
  // (`grimm_souls.sheet_id`, CS-115) rather than stored on the character, so there is one fact and
  // nothing that can disagree with it. `sheet_id` is UNIQUE, so the join is at most one row each.
  const { rows } = await db.query(
    `SELECT c.*, gs.grimm_id AS servant_grimm_id, gs.soul_key AS servant_soul_key
       FROM characters c
       LEFT JOIN grimm_souls gs ON gs.sheet_id = c.id
      WHERE c.user_id = $1 AND c.archived = false ORDER BY c.id`, [req.user.id]);
  res.json({ characters: rows.map(publicCharacter) });
});

// ── Minions: a sheet that answers to another sheet (CS-113) ─────────────
// Both sides have to be the caller's own, which is the whole security model here: a minion is a
// relation between two rows one account already owns, so there is nothing to leak and nothing to
// take. The interesting rules are the three refusals.
app.put("/api/characters/:id/owner", requireUser, async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const raw = req.body?.ownerCharacterId;
  const ownerId = raw == null || raw === "" ? null : parseInt(raw, 10) || 0;

  const { rows: mine } = await db.query(
    `SELECT id, name, owner_character_id FROM characters
      WHERE user_id = $1 AND archived = false`, [req.user.id]);
  const me = mine.find(c => c.id === id);
  if (!me) return res.status(404).json({ error: "That is not your character." });

  // A Servant's own sheet (CS-115) moves with its SOUL and only through the soul's link — one door,
  // so the soul and its sheet can never answer to two different characters. Freeing it here would
  // also make it nobody's minion, which is a ticket onto the party roster as an eighth player.
  const servant = (await db.query(
    `SELECT 1 FROM grimm_souls WHERE sheet_id = $1 AND user_id = $2`, [id, req.user.id])).rows.length;
  if (servant)
    return res.status(400).json({ error: `${me.name} is a Servant — it answers to whoever its soul does. Reassign the soul instead.` });

  if (ownerId != null) {
    const owner = mine.find(c => c.id === ownerId);
    if (!owner) return res.status(400).json({ error: "That commander is not one of your characters." });
    // 1. A sheet cannot be its own minion.
    if (ownerId === id) return res.status(400).json({ error: "A character cannot be its own minion." });
    // 2. ONE LEVEL. A minion may not command minions — a chain is not a thing anyone asked for, and
    //    the Minions tab draws one list, not a tree.
    if (owner.owner_character_id != null)
      return res.status(400).json({ error: `${owner.name} is a minion itself — minions do not command minions.` });
    // 3. And the sheet being handed over must not already be somebody's commander, for the same
    //    reason from the other end.
    if (mine.some(c => c.owner_character_id === id))
      return res.status(400).json({ error: `${me.name} commands minions of its own — free those first.` });
  }

  await db.query(`UPDATE characters SET owner_character_id = $1, updated_at = now() WHERE id = $2`,
    [ownerId, id]);
  await logEvent(id, req.user.id, ownerId == null ? "character.freed" : "character.minion",
    { ownerCharacterId: ownerId });
  const { rows } = await db.query(`SELECT * FROM characters WHERE id = $1`, [id]);
  res.json({ character: publicCharacter(rows[0]) });
});

// ── A commander levels their own Servant (CS-116) ───────────────────────
// Level is otherwise the DM's alone (`PUT /level` below). A Servant's level is different: it moves
// when its commander spends Soul Shards at a long rest (Gate of Caelum), which is the player's own
// bookkeeping. Juan, 2026-12-01: "Yes, up to the cap."
//
// So this route is narrow on purpose, and every refusal is a sentence the player can act on:
//  - only a sheet a soul points at (a Servant), owned by the caller, with a living commander;
//  - only an ADVENTURER SOUL — a Legendary Summon (Silence) has no class level, so its CR does not
//    follow from its level and the cap cannot be read off it; that stays with the DM;
//  - only up to `servantLevelCap(commander)`, the last level whose Adventurer CR is within the
//    commander's Max Servant CR. A step DOWN is always allowed, so a soul stranded above the cap
//    (a commander who lost a level) can be brought back under it.
// It writes the column and nothing else: no unlock tokens (a Servant sheet has no classes to walk
// through) and no Honor or Morality (a Servant has none). Max HP and features stay typed numbers —
// the sheet says so where the button is.
app.put("/api/characters/:id/servant-level", requireUser, async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const level = req.body?.level;
  if (!int(level, 1, 20)) return res.status(400).json({ error: "Level is 1 to 20." });

  const { rows: mine } = await db.query(
    `SELECT * FROM characters WHERE id = $1 AND user_id = $2 AND archived = false`, [id, req.user.id]);
  const row = mine[0];
  if (!row) return res.status(404).json({ error: "That is not your character." });

  const soul = (await db.query(
    `SELECT grimm_id, soul_key FROM grimm_souls WHERE sheet_id = $1 AND user_id = $2`,
    [id, req.user.id])).rows[0];
  if (!soul) return res.status(400).json({ error: `${row.name} is not a Servant — its level is your DM's to set.` });

  const sv = parseSheet(row).servant || {};
  if (sv.classLevel == null)
    return res.status(400).json({ error: `${row.name} has no class level, so its CR does not follow from its level. Your DM sets this one.` });

  const commander = row.owner_character_id == null ? null : (await db.query(
    `SELECT id, name, level FROM characters WHERE id = $1 AND user_id = $2 AND archived = false`,
    [row.owner_character_id, req.user.id])).rows[0];
  if (!commander) return res.status(400).json({ error: `${row.name} answers to nobody yet — link its soul to a commander first.` });

  const top = rules.servantLevelCap(commander.level);
  if (level > row.level && level > top)
    return res.status(400).json({ error: `Level ${level} is CR ${rules.adventurerCr(level)} — above ${commander.name}'s Max Servant CR of ${rules.maxServantCr(commander.level)}. The highest it can go is level ${top}.` });
  if (level === row.level) return res.json({ character: publicCharacter(row) });

  const { rows } = await db.query(
    `UPDATE characters SET level = $1, updated_at = now() WHERE id = $2 RETURNING *`, [level, id]);
  await logEvent(id, req.user.id, "level.servant",
    { from: row.level, to: level, commanderId: commander.id, cap: top });
  res.json({ character: publicCharacter(rows[0]) });
});

app.post("/api/characters", requireUser, async (req, res) => {
  const name = String(req.body?.name || "").trim();
  if (!CHAR_NAME.test(name)) return res.status(400).json({ error: "Give the character a name." });
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM characters WHERE user_id = $1 AND archived = false`, [req.user.id]);
  // A guard against someone filling the table, not a rule about how many characters a player may
  // have — archived ones do not count, so retiring one always makes room.
  if (rows[0].n >= 24) return res.status(400).json({ error: "That is enough characters for one account. Archive one to make room." });
  // A new character starts at the blank sheet the engine defines, so the sheet and the tests always
  // agree about what "new" means — and Dream starts at 10 (DM-01), set here and nowhere else.
  const blank = rules.blankCharacter();
  const { rows: made } = await db.query(
    `INSERT INTO characters (user_id, name, dream, sheet) VALUES ($1,$2,$3,$4) RETURNING *`,
    [req.user.id, name, rules.DREAM_START, JSON.stringify({ ...blank, name })]);
  await logEvent(made[0].id, req.user.id, "character.created", { name });
  res.json({ character: publicCharacter(made[0]) });
});

// The DM's board. A function as well as a route because /api/admin/overview sends it with the
// first paint, and the board then polls this same shape on its own while it is open.
async function partyBoard() {
  // The open tokens ride along, so the board can say that a level has been allowed and is still
  // waiting to be taken — the difference between "they are level 12" and "they may become 13".
  const { rows } = await db.query(
    `SELECT c.*, u.display_name, u.username, u.grimm_id AS user_grimm_id,
            (SELECT max(k.target_level) FROM character_unlocks k
              WHERE k.character_id = c.id AND k.kind = 'level' AND k.consumed_at IS NULL) AS pending_level,
            (SELECT count(*)::int FROM character_unlocks k
              WHERE k.character_id = c.id AND k.consumed_at IS NULL) AS open_unlocks,
            -- Whether there is a splash for the room's screen, never the picture itself: this
            -- query runs on every poll of the board and the pictures are hundreds of kilobytes.
            (SELECT a.normal <> '' FROM character_art a WHERE a.character_id = c.id) AS has_art,
            (SELECT a.hurt   <> '' FROM character_art a WHERE a.character_id = c.id) AS has_hurt_art
       FROM characters c JOIN users u ON u.id = c.user_id
      -- A minion is not a party card (CS-113, closed by CS-115). The board was the one reader of
      -- the party that CS-113 missed: GRANTABLE learned to leave minions out, and this did not, so
      -- six Servant sheets would have stood beside the seven players as their equals on the DM's
      -- own table. A minion is reached through its commander, here as everywhere else.
      WHERE c.archived = false AND c.owner_character_id IS NULL
      ORDER BY u.display_name, c.id`);

  // Every open granted effect at the table, in one query rather than one per card. They are handed
  // to the engine, not merely counted: a board that showed AC 10 beside a sheet showing AC 12 would
  // be worse than a board that said nothing at all.
  const { rows: fx } = await db.query(
    `SELECT e.id, e.character_id, e.label, e.formula, e.kind, e.payload, e.target, e.amount, e.rounds,
            e.concentration_group, fc.name AS caster_name
       FROM character_effects e
       LEFT JOIN characters fc ON fc.id = e.from_character_id
       JOIN characters c ON c.id = e.character_id
      WHERE c.archived = false AND e.ended_at IS NULL AND e.dismissed_at IS NULL
        AND e.applied_at IS NULL
      ORDER BY e.id`);
  const byCharacter = new Map();
  for (const r of fx) {
    if (!byCharacter.has(r.character_id)) byCharacter.set(r.character_id, []);
    byCharacter.get(r.character_id).push({
      // The id rides along so the board can END one. Everything else here is what the engine needs
      // to merge it; this is the one field that exists for the interface.
      id: r.id,
      label: r.label, formula: r.formula, player: r.caster_name || "",
      kind: r.kind || "modifier", payload: safeJson(r.payload),
      target: r.target, amount: r.amount, rounds: r.rounds,
      concentrationGroup: r.concentration_group,
    });
  }
  // Their Grimm Slots. Shared state already — `grimm_live` is one row per player per Grimm and both
  // the Companion and the character sheet write to it — so the DM's board only has to READ it. One
  // query for the whole table, which is eight rows, rather than one per card.
  //
  // Read-only here on purpose: a slot is the player's to spend, on either of their own screens, and
  // a third writer would be a third thing to race.
  const { rows: live } = await db.query(
    "SELECT user_id, grimm_id, stage, used, temp, temp_used, familiar FROM grimm_live");
  const liveBy = new Map(live.map(r => [`${r.user_id}|${r.grimm_id}`, r]));

  const cards = [];
  for (const r of rows) {
    const card = partyCard(r, r.display_name, byCharacter.get(r.id) || []);
    // Which Grimm this account holds — the DM's assignment, or the old name match standing in for
    // one not assigned yet. The same answer /api/me gives, worked out in the one place.
    const gid = await effectiveGrimmId({ id: r.user_id, grimm_id: r.user_grimm_id, username: r.username });
    const book = gid ? GRIMM_DATA.grimms.find(g => g.id === gid) : null;
    const row = gid ? liveBy.get(`${r.user_id}|${gid}`) : null;
    // A player who has never opened the Companion has no row, which is not the same as having no
    // Grimm: a full, rested one is the right thing to show, exactly as the spend route assumes.
    const l = gid
      ? liveDerived(row
          ? { stage: row.stage, used: row.used, temp: row.temp, tempUsed: row.temp_used, familiar: !!row.familiar }
          : { ...BLANK_LIVE })
      : null;
    card.grimm = l && { id: gid, name: book?.name || "", stage: l.stage, familiar: l.familiar,
                        left: l.left, total: l.total, base: l.base, temp: l.temp };
    cards.push(card);
  }
  await attachMinions(cards, byCharacter);
  return cards;
}

// ── A commander's minions, for the initiative board's sub-turns (CS-118) ─
// Juan, 2026-12-01: "if a character has minions they show up as a sub turn below them" — and, asked:
//   · WHICH: Servants only while the Companion has them ON THE FIELD; every other minion sheet always.
//   · WHOSE HP: a Servant's on-field hit points are the Companion's. The board SHOWS them and never
//     writes them (`hpOwner: "companion"`); a plain minion sheet is a sheet, so it is hurt through its
//     own vitals exactly as a player is.
//   · WHEN: they act on their commander's turn, straight after them — so they are not places in the
//     order and the turn pointer never lands on one. They ride on the commander's card instead.
// A Servant's MAXIMUM on the field is not here, on purpose: it moves with the Elite and with how many
// of the party are missing, and both of those live only in the Companion's browser. A guessed maximum
// would be a wrong bar; the current number alone is a true one.
// A vault Servant's own painting: the first image in its note, which is where the Companion takes its
// face from too. Relative to `grimms/`, so it is handed out as `../grimms/…` — a path the board's and
// the room's `imgSrc` pass through untouched, rather than prefixing it with `sheet/` like a plate.
const servantArt = (grimmId, soulKey) => {
  if (!String(soulKey).startsWith("vault:")) return "";
  const sv = (GRIMM_DATA.grimms.find(g => g.id === grimmId)?.servants || [])
    .find(s => statblock.vaultKey(s.name) === soulKey);
  const m = /!\[[^\]]*\]\(([^)\s]+)\)/.exec(sv?.text || "");
  return m && !/^(https?:|\/|\.\.)/.test(m[1]) ? `../grimms/${m[1]}` : "";
};

async function attachMinions(cards, granted) {
  for (const c of cards) c.minions = [];
  const ids = cards.map(c => c.id);
  if (!ids.length) return;
  const byId = new Map(cards.map(c => [c.id, c]));

  const { rows: sheets } = await db.query(
    `SELECT c.*, gs.state AS soul_state, gs.grimm_id AS soul_grimm, gs.soul_key
       FROM characters c LEFT JOIN grimm_souls gs ON gs.sheet_id = c.id
      WHERE c.archived = false AND c.owner_character_id = ANY($1::int[]) ORDER BY c.id`, [ids]);
  for (const r of sheets) {
    const ch = forRules(r, granted.get(r.id) || []);
    const conditions = (Array.isArray(ch.conditions) ? ch.conditions : [])
      .map(x => typeof x === "string" ? x : x?.name).filter(Boolean);
    const base = { charId: r.id, name: r.name, portrait: ch.portrait || "", ac: rules.armorClass(ch), conditions };
    if (r.soul_state == null) {
      byId.get(r.owner_character_id)?.minions.push({ ...base, key: `c${r.id}`, kind: "sheet",
        hpOwner: "sheet", hp: ch.hp, maxHp: rules.maxHp(ch), tempHp: ch.tempHp || 0 });
      continue;
    }
    const s = asJson(r.soul_state);
    if (!s.out) continue;
    byId.get(r.owner_character_id)?.minions.push({ ...base, key: `c${r.id}`, kind: "servant",
      portrait: base.portrait || servantArt(r.soul_grimm, r.soul_key),
      hpOwner: "companion", hp: s.hp == null ? null : Number(s.hp) || 0, maxHp: null, tempHp: 0,
      elite: !!s.elite, form: s.form || "" });
  }

  // On-field souls with no sheet of their own (or one put away in the archive): named and armoured
  // from their note, by the same reader that seeds a sheet, so the two cannot disagree.
  const { rows: souls } = await db.query(
    `SELECT gs.grimm_id, gs.soul_key, gs.character_id, gs.edits, gs.state
       FROM grimm_souls gs LEFT JOIN characters sc ON sc.id = gs.sheet_id
      WHERE gs.character_id = ANY($1::int[]) AND (gs.sheet_id IS NULL OR sc.archived = true)
      ORDER BY gs.soul_key`, [ids]);
  for (const r of souls) {
    const s = asJson(r.state);
    if (!s.out) continue;
    const vault = r.soul_key.startsWith("vault:");
    const edits = asJson(r.edits);
    const note = vault ? (GRIMM_DATA.grimms.find(g => g.id === r.grimm_id)?.servants || [])
      .find(sv => statblock.vaultKey(sv.name) === r.soul_key) : null;
    const name = vault ? note?.name : String(edits.name || "").trim();
    if (!name) continue;
    const seed = statblock.servantSeed({ name, text: note?.text || "", edits, vault });
    byId.get(r.character_id)?.minions.push({ key: `s:${r.grimm_id}:${r.soul_key}`, kind: "servant",
      charId: null, name, portrait: servantArt(r.grimm_id, r.soul_key),
      ac: Number(seed.sheet.ac) || null, conditions: [],
      hpOwner: "companion", hp: s.hp == null ? null : Number(s.hp) || 0, maxHp: null, tempHp: 0,
      elite: !!s.elite, form: s.form || "" });
  }
  // The Elite first, then the rest of the field, then the sheets that are always there.
  const rank = m => m.kind === "servant" ? (m.elite ? 0 : 1) : 2;
  for (const c of cards) c.minions.sort((a, b) => rank(a) - rank(b));
}
// Registered BEFORE "/api/characters/:id", or ":id" would swallow "party" and answer 404 for the DM.
app.get("/api/characters/party", requireUser, requireDm, async (req, res) =>
  res.json({ party: await partyBoard() }));

// The archived characters on the caller's account — what the sheet's Archived list offers back
// (CS-117). Before ":id" for the same reason as "party". `servant` says the sheet is a soul's
// (CS-115); the soul keeps pointing at it while it is put away, so a restore gives the SAME sheet back.
app.get("/api/characters/archived", requireUser, async (req, res) => {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.level, c.owner_character_id, c.updated_at, gs.soul_key AS servant
       FROM characters c LEFT JOIN grimm_souls gs ON gs.sheet_id = c.id
      WHERE c.user_id = $1 AND c.archived = true ORDER BY c.updated_at DESC, c.id`, [req.user.id]);
  res.json({ characters: rows.map(r => ({ id: r.id, name: r.name, level: r.level,
    ownerCharacterId: r.owner_character_id ?? null, servant: !!r.servant, archivedAt: r.updated_at })) });
});

app.get("/api/characters/:id", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  res.json({ character: publicCharacter(row) });
});

// The player's save. Optimistic concurrency on `version`: a stale write is refused and handed the
// newer row rather than overwriting whatever the other tab or device already saved (CS-004).
app.put("/api/characters/:id", requireUser, SHEET_JSON, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: "Not your character." });

  const { sheet, name, version } = req.body || {};
  if (sheet == null || typeof sheet !== "object" || Array.isArray(sheet))
    return res.status(400).json({ error: "That is not a sheet." });
  if (name != null && !CHAR_NAME.test(String(name).trim()))
    return res.status(400).json({ error: "Give the character a name." });
  if (!Number.isInteger(version))
    return res.status(400).json({ error: "Which version are you saving over?" });

  // Drop anything the DM owns, wherever the client put it. The columns are the truth; a key of the
  // same name inside the JSON is ignored rather than trusted, and never written back.
  const clean = { ...sheet };
  for (const k of ["level", "fate", "dream", "honor", "morality", "unspent"]) delete clean[k];

  // `fullArt` is the DM's too, but it has no column — it lives in this very JSON, which this route
  // REPLACES wholesale. So it is carried over from what is stored rather than taken from the body:
  // without this, the first autosave after a painting is assigned from the gallery would drop it,
  // and the sheet that dropped it would have no idea it ever existed. The portrait is NOT treated
  // this way on purpose — a player changing their own face is theirs to change.
  const held = parseSheet(row);
  if (held.fullArt) clean.fullArt = held.fullArt;
  else delete clean.fullArt;

  const { rows } = await db.query(
    `UPDATE characters SET sheet = $1, name = COALESCE($2, name), version = version + 1,
            updated_at = now()
      WHERE id = $3 AND user_id = $4 AND version = $5
      RETURNING *`,
    [JSON.stringify(clean), name == null ? null : String(name).trim(), row.id, req.user.id, version]);

  // PGlite does not report row counts, so the RETURNING row is the only honest answer here.
  if (!rows[0]) {
    const { rows: now } = await db.query(`SELECT * FROM characters WHERE id = $1`, [row.id]);
    return res.status(409).json({
      error: "This sheet was saved somewhere else since you opened it.",
      character: now[0] ? publicCharacter(now[0]) : null,
    });
  }
  res.json({ character: publicCharacter(rows[0]) });
});

// Archived, never deleted — the same bargain the map makes with a mis-dropped pin. (CS-117 put a
// button on it; the route itself is older.)
//
// A COMMANDER TAKES ITS MINIONS WITH IT, both ways. Archiving Salomon and leaving six sheets answering
// to a character nobody can open would strand them — no commander in the picker to group them under,
// no Minions tab to reach them from. So they go away together and come back together.
// A minion on its own may be archived freely; a Servant's sheet keeps its soul's link while it is
// away, so the Companion simply falls back to the soul's note until it is restored.
// Restoring a minion whose commander is still archived is refused — it would come back answering to
// somebody who is not there.
app.post("/api/characters/:id/archive", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  if (row.user_id !== req.user.id && req.user.role !== "dm")
    return res.status(403).json({ error: "Not your character." });
  const archived = req.body?.archived !== false;

  if (!archived && row.owner_character_id != null) {
    const owner = (await db.query(`SELECT name, archived FROM characters WHERE id = $1`,
      [row.owner_character_id])).rows[0];
    if (owner?.archived)
      return res.status(400).json({ error: `${row.name} answers to ${owner.name}, who is archived. Restore ${owner.name} instead — ${row.name} comes back with them.` });
  }
  // Its minions in the state they are about to LEAVE — so a restore brings back the archived ones,
  // and an archive takes the live ones.
  const { rows: minions } = await db.query(
    `SELECT id FROM characters WHERE owner_character_id = $1 AND archived = $2`, [row.id, !archived]);
  const ids = [row.id, ...minions.map(m => m.id)];

  // The 24-character guard counts unarchived rows, so a restore has to fit inside it, all of it.
  if (!archived) {
    const { rows: count } = await db.query(
      `SELECT count(*)::int AS n FROM characters WHERE user_id = $1 AND archived = false`, [row.user_id]);
    if (count[0].n + ids.length > 24)
      return res.status(400).json({ error: `That would make ${count[0].n + ids.length} characters — the limit is 24. Archive ${count[0].n + ids.length - 24} first.` });
  }

  await db.query(`UPDATE characters SET archived = $1, updated_at = now() WHERE id = ANY($2::int[])`,
    [archived, ids]);
  await logEvent(row.id, req.user.id, archived ? "character.archived" : "character.restored",
    minions.length ? { minions: minions.map(m => m.id) } : {});
  for (const m of minions)
    await logEvent(m.id, req.user.id, archived ? "character.archived" : "character.restored",
      { withCommander: row.id });
  res.json({ ok: true, count: ids.length });
});

app.get("/api/characters/:id/events", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const { rows } = await db.query(
    `SELECT e.id, e.action, e.detail, e.note, e.at, u.display_name AS actor
       FROM character_events e LEFT JOIN users u ON u.id = e.actor_id
      WHERE e.character_id = $1 ORDER BY e.id DESC LIMIT 200`, [row.id]);
  res.json({ events: rows.map(r => ({ ...r, detail: safeJson(r.detail) })) });
});

// ── What only the DM may set ────────────────────────────────
// Level, Dream and Fate. Each writes its column, records the change with actor and before/after, and
// — for a level — issues the allocations and the unlock tokens that go with it.
//
// There are two ways a level moves, and they are different on purpose.
//
//   /level/allow  opens the NEXT level and changes nothing else. The player's sheet grows a LEVEL UP
//                 button, and the column rises when they press it — so the features, the subclass
//                 and the ASI are settled in the same breath as the number, rather than a sheet
//                 sitting at a level whose features nobody has filled in yet.
//   PUT /level    sets the column outright. It is the correction and the rollback (CS-066): a level
//                 typed in by hand, or taken back. It still issues a token per level gained, so the
//                 player is walked through what those levels brought; because the column is already
//                 there, spending that token adds the features without moving the number again.
app.put("/api/characters/:id/level", requireUser, requireDm, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const { level, note } = req.body || {};
  if (!int(level, 1, 20)) return res.status(400).json({ error: "Level is 1 to 20." });

  const alloc = rules.levelAllocations(row.level, level);
  const { rows } = await db.query(
    `UPDATE characters SET level = $1,
            honor_unspent = honor_unspent + $2, morality_unspent = morality_unspent + $3,
            updated_at = now()
      WHERE id = $4 RETURNING *`, [level, alloc.honor, alloc.morality, row.id]);

  // One unlock token per level gained, so the advancement choices it opens can be spent exactly once.
  for (let i = 0; i < alloc.levels; i++)
    await db.query(
      `INSERT INTO character_unlocks (character_id, kind, note, target_level, granted_by)
       VALUES ($1,'level',$2,$3,$4)`,
      [row.id, `Level ${row.level + i + 1}`, row.level + i + 1, req.user.id]);

  // A rollback takes its unspent permissions with it. An open token for a level the character no
  // longer has on the way would otherwise sit there offering a LEVEL UP back to it.
  if (level < row.level)
    await db.query(
      `DELETE FROM character_unlocks
        WHERE character_id = $1 AND kind = 'level' AND consumed_at IS NULL AND target_level > $2`,
      [row.id, level]);

  await logEvent(row.id, req.user.id, "level.set",
    { from: row.level, to: level, allocations: alloc }, note);
  res.json({ character: publicCharacter(rows[0]), allocations: alloc });
});

// Open the next level without taking it. The level the token names is computed here rather than
// accepted from the request, so a DM cannot hand out level 20 by typo, and an open one is not
// re-issued — two LEVEL UP buttons for one level would be two levels.
app.post("/api/characters/:id/level/allow", requireUser, requireDm, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  if (row.level >= 20) return res.status(400).json({ error: "Level 20 is the last one." });

  const target = row.level + 1;
  const { rows: open } = await db.query(
    `SELECT id FROM character_unlocks
      WHERE character_id = $1 AND kind = 'level' AND consumed_at IS NULL AND target_level IS NOT NULL`,
    [row.id]);
  if (open[0])
    return res.status(400).json({ error: "A level is already waiting for this character to take it." });

  const { rows } = await db.query(
    `INSERT INTO character_unlocks (character_id, kind, note, target_level, granted_by)
     VALUES ($1,'level',$2,$3,$4) RETURNING id, kind, note, target_level, granted_at`,
    [row.id, `Level ${target}`, target, req.user.id]);
  await logEvent(row.id, req.user.id, "level.allowed",
    { to: target, unlockId: rows[0].id }, req.body?.note);
  res.json({ unlock: rows[0], targetLevel: target, character: publicCharacter(row) });
});

// Dream rises only through a special campaign event, and the event is the point: the note is what
// the DM is actually recording (DM-02, RES-03, APR-05). No increment is assumed.
app.put("/api/characters/:id/dream", requireUser, requireDm, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const { dream, note } = req.body || {};
  if (!int(dream, 0, 40)) return res.status(400).json({ error: "Dream is 0 to 40." });
  // The ruling is that Dream moves only through a special campaign event (DM-02, RES-03), so the
  // event is not optional metadata — it is the thing being recorded. A change with nothing named
  // would leave a score nobody can account for six months later.
  // It reads as "Dream moves only by 1", which is not the rule and never was — any amount is
  // allowed, the EVENT is what is required.
  if (dream !== row.dream && !String(note || "").trim())
    return res.status(400).json({ error: "Name the campaign event — Dream only moves when one is recorded." });
  const { rows } = await db.query(
    `UPDATE characters SET dream = $1, updated_at = now() WHERE id = $2 RETURNING *`, [dream, row.id]);
  await logEvent(row.id, req.user.id, "dream.set", { from: row.dream, to: dream }, note);
  res.json({ character: publicCharacter(rows[0]) });
});

app.put("/api/characters/:id/fate", requireUser, requireDm, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const { fate, note } = req.body || {};
  if (!int(fate, 0, 99)) return res.status(400).json({ error: "Fate is 0 to 99." });
  const { rows } = await db.query(
    `UPDATE characters SET fate = $1, updated_at = now() WHERE id = $2 RETURNING *`, [fate, row.id]);
  await logEvent(row.id, req.user.id, "fate.granted", { from: row.fate, to: fate }, note);
  res.json({ character: publicCharacter(rows[0]) });
});

// ── What the DM may set ON THE SHEET ────────────────────────
// Everything above writes a COLUMN the DM owns. The three routes below reach into the sheet JSON,
// which is the player's own document, and that is a deliberate exception rather than a loosening.
//
// The reason is the table. The DM is the one holding the damage roll, and a board that shows hit
// points but cannot change them is a board that gets read once and then replaced by "Rory, you're
// on 38" shouted across the room. Wounds, Exhaustion and a condition are adjudications — the DM
// decides them out loud and then somebody has to type them.
//
// So it is narrow, and the narrowness is the design:
//
//   * A WHITELIST of keys, each bounded by the engine's own constants. A key not named here is a
//     400, never a silent no-op — a typo should fail loudly rather than look like it worked.
//   * `version` is bumped, so a player with that sheet open is TOLD it changed somewhere else and
//     offered the server's copy, instead of quietly saving their stale hit points back over it
//     (CS-004). This is also why the sheet's own poller re-reads these keys: see store.js.
//   * Every change lands in character_events with the actor, the before and the after, exactly as
//     a level or a Dream score does. Nothing the DM does here is anonymous.
//
// What is NOT reachable from here, on purpose: abilities, classes, the inventory, the spellbook,
// the journal — anything that is a player's authorship rather than a table adjudication.
const vitalStr = (v, n) => String(v ?? "").trim().slice(0, n);
const vitalId = (v, prefix) => vitalStr(v, 40) || `${prefix}:${randomBytes(4).toString("hex")}`;

// A condition keeps its engine id when it names one of the campaign's four rewritten conditions, so
// the sheet does not stack a rewritten condition on its 5e namesake (RES-08). Anything else is a
// free-text condition, which is what the sheet's own "+ condition" writes.
const cleanConditions = list => (Array.isArray(list) ? list : []).map(c => {
  const raw = typeof c === "string" ? { name: c } : (c || {});
  const known = rules.CONDITIONS[vitalStr(raw.id, 40)] || rules.CONDITIONS[vitalStr(raw.name, 40).toLowerCase()];
  const name = vitalStr(known ? known.name : raw.name, 40);
  if (!name) return null;
  return { id: known ? known.id : vitalId(raw.id, "x"), name };
}).filter(Boolean).slice(0, 24);

// An injury is a named thing that heals, not a counter: the DCs read the UNHEALED ones, and the
// sheet's own list is what the player reads back later.
const cleanInjuries = list => (Array.isArray(list) ? list : []).map(i => {
  if (!i || typeof i !== "object") return null;
  return { id: vitalId(i.id, "inj"), name: vitalStr(i.name, 80) || "Injury",
           why: vitalStr(i.why, 160), healed: !!i.healed };
}).filter(Boolean).slice(0, 24);

// `{ id, die, rounds, why, active }` — the shape rules.js counts down through tickTimed with the
// modifiers and the turn grants. `rounds: null` means until used, which is what a DM's nod is.
const cleanInspiration = list => (Array.isArray(list) ? list : []).map(d => {
  const die = vitalStr(d?.die, 4);
  if (!rules.INSPIRATION_DICE.includes(die)) return null;
  return { id: vitalId(d?.id, "insp"), die,
           rounds: int(d?.rounds, 1, 100) ? d.rounds : null,
           why: vitalStr(d?.why, 60), active: d?.active !== false };
}).filter(Boolean).slice(0, 12);

// The eight keys above, read back. This is what makes the board's writes ARRIVE: a player's sheet
// holds its own JSON and never re-reads it, so without this a DM's "you're on 38" would sit in the
// database until the player reloaded, and their next autosave would be a conflict rather than a
// correction. Small on purpose — it is polled beside the unlocks and the granted effects, and the
// one thing it must not do is send a whole sheet every five seconds.
//
// `version` is here so the client can tell "nothing has changed" from "something has", without
// comparing eight values itself. Not DM-only: it is the player's OWN sheet they are reading.
// `round` and `inCombat` joined them when the initiative board became the table's clock: the DM's
// "next round" writes them onto every sheet (POST /api/initiative/clock) and each sheet picks the
// new round up here, on the poll it was already making, and runs its own expiry. The sheet's own
// button still works and is still the player's — this is a second hand on the same clock, not a
// replacement for it.
const VITAL_KEYS = ["hp", "tempHp", "wounds", "exhaustion", "dreamExhaustion", "hollowingFractures",
                    "conditions", "injuries", "inspiration", "used", "round", "inCombat", "fightId"];

app.get("/api/characters/:id/vitals", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const sheet = parseSheet(row);
  res.json({
    version: row.version,
    vitals: Object.fromEntries(VITAL_KEYS.map(k => [k, sheet[k] ?? null])),
  });
});

app.put("/api/characters/:id/vitals", requireUser, requireDm, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });

  const patch = req.body?.vitals;
  if (!patch || typeof patch !== "object" || Array.isArray(patch))
    return res.status(400).json({ error: "Nothing to set." });

  const sheet = parseSheet(row);
  // Bounded by what the engine says the sheet's own maximum is — modifiers and granted effects
  // included, so a Bless that raised the ceiling raises what may be typed into it.
  const top = Math.max(1, rules.maxHp(forRules(row)));
  const next = {}, before = {};

  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case "hp":
        if (!int(value, 0, top)) return res.status(400).json({ error: `Hit points are 0 to ${top}.` });
        next.hp = value; break;
      case "tempHp":
        if (!int(value, 0, 999)) return res.status(400).json({ error: "Temporary hit points are 0 to 999." });
        next.tempHp = value; break;
      case "wounds":
        if (!int(value, 0, 20)) return res.status(400).json({ error: "Wounds are 0 to 20." });
        next.wounds = value; break;
      case "exhaustion":
        if (!int(value, 0, 6)) return res.status(400).json({ error: "Exhaustion is 0 to 6." });
        next.exhaustion = value; break;
      case "dreamExhaustion":
        if (!int(value, 0, rules.DREAM_EXHAUSTION_MAX))
          return res.status(400).json({ error: `Dream Exhaustion is 0 to ${rules.DREAM_EXHAUSTION_MAX}.` });
        next.dreamExhaustion = value; break;
      // The Hollowing's Fracture count. The DM owns it — the third Fracture is a permanent character
      // change, so nothing else in the stack is allowed to write it.
      case "hollowingFractures":
        if (!int(value, 0, rules.HOLLOWING_FRACTURES_TO_HOLLOW))
          return res.status(400).json({
            error: `Hollowing Fractures is 0 to ${rules.HOLLOWING_FRACTURES_TO_HOLLOW}.` });
        next.hollowingFractures = value; break;
      case "conditions":
        if (!Array.isArray(value)) return res.status(400).json({ error: "Conditions are a list." });
        next.conditions = cleanConditions(value); break;
      case "injuries":
        if (!Array.isArray(value)) return res.status(400).json({ error: "Injuries are a list." });
        next.injuries = cleanInjuries(value); break;
      case "inspiration":
        if (!Array.isArray(value)) return res.status(400).json({ error: "Inspiration is a list of dice." });
        next.inspiration = cleanInspiration(value); break;
      // What they have spent of this turn. The DM's initiative board draws the same pips the player
      // is looking at and spends through the same field the sheet writes, so there is one answer to
      // "has she used her Reaction" wherever it is asked. Unbounded against the ALLOWANCE on
      // purpose: the allowance is the engine's, it moves with a grant, and a board clamping it here
      // would be a second opinion about what Haste is worth. The sheet's own tracker is the
      // referee, and both ends only ever write a count.
      case "used":
        if (!value || typeof value !== "object" || Array.isArray(value))
          return res.status(400).json({ error: "A turn's spending is an object." });
        next.used = Object.fromEntries(rules.TURN_KINDS
          .filter(k => value[k] != null)
          .map(k => [k, Math.max(0, Math.min(9, Math.trunc(Number(value[k]) || 0)))]));
        break;
      default:
        return res.status(400).json({ error: `The board does not set "${vitalStr(key, 40)}".` });
    }
    before[key] = sheet[key] ?? null;
  }

  const { rows } = await db.query(
    `UPDATE characters SET sheet = $1, version = version + 1, updated_at = now()
      WHERE id = $2 RETURNING *`, [JSON.stringify({ ...sheet, ...next }), row.id]);
  await logEvent(row.id, req.user.id, "vitals.set", { before, after: next }, req.body?.note);
  res.json({ character: publicCharacter(rows[0]) });
});

// Honor and Morality, set outright. `allocate` above is the player spending one point inside an
// axis, one at a time, from what a level issued; this is the DM writing the score — a campaign
// event that cost somebody three Order, or a number being brought in line with the paper sheet.
// The unspent counters are settable for the same reason: an allocation granted by mistake has to be
// takeable back without inventing an event to spend it on.
app.put("/api/characters/:id/axes", requireUser, requireDm, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });

  const COLUMN = { order: "honor_order", chaos: "honor_chaos",
                   good: "morality_good", evil: "morality_evil",
                   honorUnspent: "honor_unspent", moralityUnspent: "morality_unspent" };
  const axes = req.body?.axes;
  if (!axes || typeof axes !== "object" || Array.isArray(axes))
    return res.status(400).json({ error: "Nothing to set." });

  const sets = [], vals = [], before = {}, after = {};
  for (const [key, value] of Object.entries(axes)) {
    const col = COLUMN[key];
    if (!col) return res.status(400).json({ error: `Not an axis: "${vitalStr(key, 40)}".` });
    if (!int(value, 0, 99)) return res.status(400).json({ error: "An axis is 0 to 99." });
    vals.push(value);
    sets.push(`${col} = $${vals.length}`);
    before[key] = row[col]; after[key] = value;
  }
  if (!sets.length) return res.status(400).json({ error: "Nothing to set." });

  vals.push(row.id);
  const { rows } = await db.query(
    `UPDATE characters SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $${vals.length} RETURNING *`, vals);
  await logEvent(row.id, req.user.id, "axes.set", { before, after }, req.body?.note);
  res.json({ character: publicCharacter(rows[0]) });
});

// A benefit the DM hands somebody directly — an aura, a blessing, a ruling that lasts three rounds.
// It is the SAME row a player's seal makes, through the same contract in targets.js, with no caster
// behind it: `from_character_id` is null and the board says "the DM" where a cast says a name.
//
// Written this way rather than as a sheet patch for the reason the whole effects table exists: an
// ongoing bonus read from outside the sheet never races the player's autosave, and it can be ended
// later by one row going quiet instead of a second patch that has to remember what it changed.
app.post("/api/characters/:id/effects", requireUser, requireDm, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });

  const label = String(req.body?.label || "").trim().slice(0, 60);
  if (!label) return res.status(400).json({ error: "Name it — that name is what their sheet shows." });

  const benefits = targets.cleanBenefits(req.body?.benefits);
  if (!benefits.length) return res.status(400).json({ error: "That grants nothing." });
  // Resolved against the RECIPIENT. A derivation means "the caster's own modifier" and there is no
  // caster here, so what the DM writes is a flat number and this only freezes it.
  const resolved = benefits.map(b => targets.resolveBenefit(forRules(row), b))
    .filter(b => !targets.benefitIsEmpty(b));
  if (!resolved.length) return res.status(400).json({ error: "That works out to nothing right now." });

  const group = `dm-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const made = [];
  for (const b of resolved) {
    const { rows } = await db.query(
      `INSERT INTO character_effects
         (character_id, from_character_id, from_user_id, label, formula, note,
          kind, payload, target, amount, rounds, concentration_group)
       VALUES ($1,NULL,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [row.id, req.user.id, label, b.formula, b.note,
       b.kind, JSON.stringify(b.payload || {}), b.target, b.amount, b.rounds, group]);
    made.push(rows[0].id);
    await logEvent(row.id, req.user.id, "effect.granted",
      { effectId: rows[0].id, label, from: "the DM", kind: b.kind,
        says: targets.benefitSays(b), rounds: b.rounds, group }, req.body?.note);
  }
  res.json({ granted: made.length, group });
});

// ── What the player may spend ───────────────────────────────
// A Fate use. The player calls it — there is no approval gate (DM-04) — but the charge is spent
// server-side, once, and the balance can never go below zero or be restored by anything here.
//
// `useId` is generated by the sheet before it asks, and it is the whole idempotency story: the
// primary key on character_fate_spends refuses the second arrival of the same use, so a retry, a
// double tap or a reload mid-request costs one charge rather than two.
app.post("/api/characters/:id/fate/spend", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: "Not your character." });

  const useId = String(req.body?.useId || "");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(useId))
    return res.status(400).json({ error: "That Fate use has no id." });

  const { rows: already } = await db.query(
    `SELECT balance_after FROM character_fate_spends WHERE use_id = $1 AND character_id = $2`,
    [useId, row.id]);
  if (already[0]) return res.json({ fate: already[0].balance_after, repeated: true });

  // Atomic, and the guard is in the predicate: a balance of zero matches nothing and spends nothing.
  const { rows: spent } = await db.query(
    `UPDATE characters SET fate = fate - 1, updated_at = now()
      WHERE id = $1 AND user_id = $2 AND fate > 0 RETURNING fate`, [row.id, req.user.id]);
  if (!spent[0]) return res.status(400).json({ error: "You have no Fate to spend." });

  await db.query(
    `INSERT INTO character_fate_spends (use_id, character_id, balance_after) VALUES ($1,$2,$3)`,
    [useId, row.id, spent[0].fate]);
  // Both faces, the ties that were rerolled and the selected result are the player's to report; the
  // narrative retcon is the DM's to write, and neither is a precondition of the charge (FD-03).
  await logEvent(row.id, req.user.id, "fate.spent", {
    useId, balanceAfter: spent[0].fate,
    emphasis: req.body?.emphasis ?? null, original: req.body?.original ?? null,
  }, req.body?.note);
  res.json({ fate: spent[0].fate });
});

// Spending one of the allocations a granted level issued. The player chooses within the axis; a DM
// may also assign it. Single-use: the counter is decremented in the same statement that reads it.
app.post("/api/characters/:id/allocate", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  if (row.user_id !== req.user.id && req.user.role !== "dm")
    return res.status(403).json({ error: "Not your character." });

  const axis = String(req.body?.axis || "");
  const COLUMN = { order: ["honor_order", "honor_unspent"], chaos: ["honor_chaos", "honor_unspent"],
                   good: ["morality_good", "morality_unspent"], evil: ["morality_evil", "morality_unspent"],
                   law: ["honor_order", "honor_unspent"] };
  const pair = COLUMN[axis];
  if (!pair) return res.status(400).json({ error: "Order, Chaos, Good or Evil." });
  const [score, unspent] = pair;

  const { rows } = await db.query(
    `UPDATE characters SET ${score} = ${score} + 1, ${unspent} = ${unspent} - 1, updated_at = now()
      WHERE id = $1 AND ${unspent} > 0 RETURNING *`, [row.id]);
  if (!rows[0]) return res.status(400).json({ error: "No allocation left to spend." });
  await logEvent(row.id, req.user.id, "axis.allocated", { axis, column: score }, req.body?.note);
  res.json({ character: publicCharacter(rows[0]) });
});

// ── Unlocks: the DM opens an advancement, the player spends it ──
app.get("/api/characters/:id/unlocks", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const { rows } = await db.query(
    `SELECT id, kind, note, target_level, granted_at, consumed_at, choice FROM character_unlocks
      WHERE character_id = $1 ORDER BY id DESC`, [row.id]);
  res.json({ unlocks: rows.map(r => ({ ...r, choice: safeJson(r.choice) })) });
});

app.post("/api/characters/:id/unlocks", requireUser, requireDm, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const kind = String(req.body?.kind || "");
  if (!["level", "asi", "feat"].includes(kind))
    return res.status(400).json({ error: "An unlock is a level, an asi or a feat." });
  const { rows } = await db.query(
    `INSERT INTO character_unlocks (character_id, kind, note, granted_by) VALUES ($1,$2,$3,$4)
     RETURNING id, kind, note, granted_at`,
    [row.id, kind, String(req.body?.note || "").slice(0, 200), req.user.id]);
  await logEvent(row.id, req.user.id, "unlock.granted", { kind, unlockId: rows[0].id }, req.body?.note);
  res.json({ unlock: rows[0] });
});

app.post("/api/characters/:id/unlocks/:unlockId/consume", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: "Not your character." });
  const choice = req.body?.choice;
  if (choice != null && (typeof choice !== "object" || Array.isArray(choice)))
    return res.status(400).json({ error: "That is not a choice." });
  // `consumed_at IS NULL` in the predicate is what makes an unlock single-use.
  const { rows } = await db.query(
    `UPDATE character_unlocks SET consumed_at = now(), choice = $1
      WHERE id = $2 AND character_id = $3 AND consumed_at IS NULL
      RETURNING id, kind, note, target_level, choice`,
    [JSON.stringify(choice || {}), parseInt(req.params.unlockId, 10) || 0, row.id]);
  if (!rows[0]) return res.status(400).json({ error: "That unlock is already spent." });

  // A level token is the player's permission to take the level the DM opened, so taking it moves the
  // column — the one path by which a level rises other than the DM setting it outright. The guard is
  // in the predicate: `level = target - 1` means a token applies only from the level below it, so two
  // tokens granted at once land in order, and a token for a level the character already has (a DM
  // correction, a reload mid-request) raises nothing and issues no allocations.
  let character = publicCharacter(row);
  let allocations = { honor: 0, morality: 0, levels: 0 };
  const target = Number(rows[0].target_level) || 0;
  if (rows[0].kind === "level" && int(target, 1, 20)) {
    const { rows: raised } = await db.query(
      `UPDATE characters SET level = $1,
              honor_unspent = honor_unspent + 1, morality_unspent = morality_unspent + 1,
              updated_at = now()
        WHERE id = $2 AND level = $3 RETURNING *`, [target, row.id, target - 1]);
    if (raised[0]) {
      character = publicCharacter(raised[0]);
      allocations = rules.levelAllocations(target - 1, target);
      await logEvent(row.id, req.user.id, "level.taken",
        { from: target - 1, to: target, unlockId: rows[0].id, allocations }, req.body?.note);
    }
  }

  await logEvent(row.id, req.user.id, "unlock.consumed",
    { unlockId: rows[0].id, kind: rows[0].kind, targetLevel: target || null, choice });
  res.json({ unlock: { ...rows[0], choice: safeJson(rows[0].choice) }, character, allocations });
});

function safeJson(t) { try { return JSON.parse(t || "{}"); } catch { return {}; } }

// ── What one player's seal does to another's character ──────────────────
// A seal carries what it grants, written in the builder and saved with the build. Casting it at the
// party lands one row per target per benefit, and the recipient's sheet is never touched: see the
// note on `character_effects` in db.js for why that is the whole design.
//
// The menu the builder writes a benefit against. Served rather than bundled so that the one list a
// target can be applied from is the one list it can be offered from — the builder cannot import the
// engine, and a hand-copied list is how a seal ends up granting a row the sheet does not have.
app.get("/api/mod-targets", requireUser, (req, res) => res.json({
  targets: targets.MOD_TARGETS,
  rounds: targets.BENEFIT_ROUNDS,
  max: targets.BENEFITS_MAX,
  // How big one amount may be. Served for the same reason as everything else here: the builder and
  // the Admin board are plain scripts, and a number typed into either of them is refused by
  // `cleanBenefit` if the two disagree.
  amountMax: targets.MOD_AMOUNT_MAX,
  // Everything else a benefit may be, and the vocabulary each kind picks from. Served for the same
  // reason the targets are: the builder cannot import the engine, and a hand-copied list of damage
  // types is how a seal ends up granting resistance to something that does not exist.
  kinds: targets.BENEFIT_KINDS,
  damageTypes: rules.DAMAGE_TYPES.map(d => ({ id: d.id, name: d.name })),
  standings: [{ id: "resistant", name: "resistant to" }, { id: "immune", name: "immune to" }],
  turnKinds: rules.TURN_KINDS,
  // The four conditions this campaign REWROTE, and the Inspiration dice. Here for the same reason
  // as everything above it: the Admin board hands these out from a row, it is a plain script that
  // cannot import rules.js, and a hand-copied list is how a board ends up writing a condition id
  // the sheet has no text for. The standard conditions are not listed — they work as printed, and
  // the board writes those as free text, exactly as the sheet's own "+ condition" does.
  conditions: Object.values(rules.CONDITIONS).map(c => ({ id: c.id, name: c.name, note: c.note || "" })),
  inspirationDice: rules.INSPIRATION_DICE,
}));

// ── The condition catalogue ─────────────────────────────────
// 5e's fourteen as this table plays them, and the states the Cognitions name, written out. Served
// for the same reason `/api/mod-targets` is: the Builder's Conditions tab is a plain script that
// cannot import a module, and the one list a condition can be APPLIED from (the DM's library, seeded
// from this) had better be the one list it is EXPLAINED from. It was typed into the Builder until
// the initiative board needed it too; `sheet/js/conditions.js` owns it now.
//
// Reference data, so every signed-in account may read it — a player looking up Hollowed is the
// whole point of the tab.
app.get("/api/conditions", requireUser, (req, res) => res.json({
  standard: conditionBook.STANDARD,
  named: conditionBook.NAMED,
}));

// Who may be granted to. The player's answer to the DM's party board, and deliberately much
// thinner: names and faces, no stats. A DM's own characters are not on it — they are the NPCs and
// the monsters, and a player's seal does not reach them from here.
// ⚠️ A MINION IS NOT ON IT EITHER (CS-113). The moment a minion became an ordinary `characters`
// row it would otherwise have appeared in every player's Cast To Ally picker and on the party
// roster — so a necromancer with six souls would have buried the seven actual players in a list
// nobody could use. A minion is reached through its commander's Minions tab and nowhere else.
const GRANTABLE = `FROM characters c JOIN users u ON u.id = c.user_id
                   WHERE c.archived = false AND u.role <> 'dm'
                     AND c.owner_character_id IS NULL`;

app.get("/api/party/roster", requireUser, async (req, res) => {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.user_id, u.display_name, c.sheet ${GRANTABLE} ORDER BY u.display_name, c.id`);
  // …EXCEPT YOUR OWN (Juan, 2026-12-01: a commander "should be able" to buff their own Servant).
  // The caller's minions ride along, each saying whose it is, and the picker offers one only when
  // its commander is the one casting. Nobody else's minions are ever sent: the roster is still the
  // table, and six souls are still not six players.
  const { rows: minions } = await db.query(
    `SELECT c.id, c.name, c.sheet, c.owner_character_id, gs.soul_key AS servant
       FROM characters c
       JOIN characters o ON o.id = c.owner_character_id AND o.archived = false
       LEFT JOIN grimm_souls gs ON gs.sheet_id = c.id
      WHERE c.user_id = $1 AND c.archived = false ORDER BY c.id`, [req.user.id]);
  res.json({ roster: [
    ...rows.map(r => {
      const s = safeJson(r.sheet);
      return { id: r.id, name: r.name, player: r.display_name,
               portrait: s.portrait || "", mine: r.user_id === req.user.id };
    }),
    ...minions.map(r => ({ id: r.id, name: r.name, player: req.user.display_name || "",
      portrait: safeJson(r.sheet).portrait || "", mine: true,
      ownerCharacterId: r.owner_character_id, servant: !!r.servant })),
  ] });
});

const CAST_TARGETS_MAX = 8;

// One cast: one caster, up to eight targets, up to six benefits, one concentration group so that
// dropping it ends every row the cast made at once.
app.post("/api/effects", requireUser, async (req, res) => {
  const casterId = parseInt(req.body?.fromCharacterId, 10) || 0;
  const { rows: mine } = await db.query(
    `SELECT * FROM characters WHERE id = $1 AND user_id = $2 AND archived = false`,
    [casterId, req.user.id]);
  const caster = mine[0];
  if (!caster) return res.status(403).json({ error: "That is not your character." });

  const label = String(req.body?.label || "").trim().slice(0, 60);
  if (!label) return res.status(400).json({ error: "A cast needs the seal's name." });

  // Cleaned against the engine's own list, so a hand-edited save cannot put a row the sheet could
  // not apply into somebody else's modifiers.
  const benefits = targets.cleanBenefits(req.body?.benefits);
  if (!benefits.length) return res.status(400).json({ error: "That seal grants nothing." });

  const ids = [...new Set((Array.isArray(req.body?.targets) ? req.body.targets : [])
    .map(n => parseInt(n, 10) || 0).filter(Boolean))];
  if (!ids.length) return res.status(400).json({ error: "Choose who it lands on." });
  if (ids.length > CAST_TARGETS_MAX)
    return res.status(400).json({ error: `One cast reaches ${CAST_TARGETS_MAX} characters.` });

  // Every target has to be grantable on its own terms — not archived, and not the DM's — or be one
  // of the CASTER's own minions (a Servant included). Only the caster's: Salomon's seal reaches his
  // Servants, not Solomon's, and not the ones answering to his other character.
  const { rows: table } = await db.query(
    `SELECT c.id, c.name ${GRANTABLE} AND c.id = ANY($1::int[])`, [ids]);
  const { rows: own } = await db.query(
    `SELECT c.id, c.name FROM characters c
      WHERE c.id = ANY($1::int[]) AND c.archived = false
        AND c.user_id = $2 AND c.owner_character_id = $3`, [ids, req.user.id, caster.id]);
  const ok = [...table, ...own];
  if (ok.length !== ids.length)
    return res.status(400).json({ error: "One of those isn't a character you can grant to." });

  // Resolved against the CASTER, once, here. A benefit worth "my Dream modifier" is worth the
  // caster's Dream modifier on every sheet it lands on, and goes on being worth it after the caster
  // levels, or drops, or dies.
  const casterSheet = forRules(caster);
  const resolved = benefits.map(b => targets.resolveBenefit(casterSheet, b))
    .filter(b => !targets.benefitIsEmpty(b));
  if (!resolved.length) return res.status(400).json({ error: "Every one of those works out to zero right now." });

  const group = `cast-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const made = [];
  for (const t of ok) for (const b of resolved) {
    const { rows } = await db.query(
      `INSERT INTO character_effects
         (character_id, from_character_id, from_user_id, label, formula, note,
          kind, payload, target, amount, rounds, concentration_group)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [t.id, caster.id, req.user.id, label, b.formula, b.note,
       b.kind, JSON.stringify(b.payload || {}), b.target, b.amount, b.rounds, group]);
    made.push(rows[0].id);
    // On the RECIPIENT's log, because that is the sheet it changed — and the one whose player will
    // be asking in six weeks where the +2 came from.
    await logEvent(t.id, req.user.id, "effect.granted",
      { effectId: rows[0].id, label, from: caster.name, kind: b.kind,
        says: targets.benefitSays(b), rounds: b.rounds, group });
  }
  res.json({ granted: made.length, group, targets: ok.map(t => t.name) });
});

const publicEffect = r => ({
  id: r.id, label: r.label, formula: r.formula, note: r.note,
  kind: r.kind || "modifier", payload: safeJson(r.payload),
  target: r.target, amount: r.amount, rounds: r.rounds,
  concentrationGroup: r.concentration_group,
  player: r.caster_name || "", fromCharacterId: r.from_character_id,
  grantedAt: r.granted_at, appliedAt: r.applied_at || null,
});

// What is on me right now. The recipient's own sheet polls this beside its unlocks.
//
// A one-time grant that has been taken (`applied_at`) is left out: it is spent, and the sheet it
// landed on has the hit points to show for it. An ongoing one stays until it ends or is dropped.
app.get("/api/characters/:id/effects", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const { rows } = await db.query(
    `SELECT e.*, c.name AS caster_name FROM character_effects e
       LEFT JOIN characters c ON c.id = e.from_character_id
      WHERE e.character_id = $1 AND e.ended_at IS NULL AND e.dismissed_at IS NULL
        AND e.applied_at IS NULL
      ORDER BY e.id`, [row.id]);
  res.json({ effects: rows.map(publicEffect) });
});

// Taking a one-time grant: healing, or temporary hit points. The recipient's OWN client writes the
// hit points to their own sheet — this only records that the offer is spent, so the same heal
// cannot be taken twice and the table can see afterwards what it was worth.
//
// `applied_at IS NULL` in the predicate is the whole mechanism, exactly as `consumed_at` is for an
// unlock: a double tap or a retried request finds nothing to update and changes nothing.
app.post("/api/effects/:id/apply", requireUser, async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const { rows: found } = await db.query(
    `SELECT e.*, c.user_id AS owner_id FROM character_effects e
       JOIN characters c ON c.id = e.character_id WHERE e.id = $1`, [id]);
  const e = found[0];
  if (!e) return res.status(404).json({ error: "No such effect." });
  if (e.owner_id !== req.user.id)
    return res.status(403).json({ error: "That is not yours to take." });
  if (e.kind !== "heal" && e.kind !== "tempHp")
    return res.status(400).json({ error: "That one is not something you take — it is already on you." });

  const note = String(req.body?.note || "").slice(0, 80);
  const { rows } = await db.query(
    `UPDATE character_effects SET applied_at = now(), applied_note = $1
      WHERE id = $2 AND applied_at IS NULL AND ended_at IS NULL AND dismissed_at IS NULL
      RETURNING id`, [note, id]);
  if (!rows[0]) return res.status(400).json({ error: "That one is already taken." });
  await logEvent(e.character_id, req.user.id, "effect.applied",
    { effectId: id, label: e.label, kind: e.kind, note });
  res.json({ ok: true });
});

// Dropped by the recipient, or taken back by the caster. Both are the same row going quiet, and
// which of the two columns is set is the only record of who ended it.
app.delete("/api/effects/:id", requireUser, async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const { rows } = await db.query(
    `SELECT e.*, c.user_id AS owner_id FROM character_effects e
       JOIN characters c ON c.id = e.character_id WHERE e.id = $1`, [id]);
  const e = rows[0];
  if (!e) return res.status(404).json({ error: "No such effect." });
  const recipient = e.owner_id === req.user.id;
  const caster = e.from_user_id === req.user.id;
  if (!recipient && !caster && req.user.role !== "dm")
    return res.status(403).json({ error: "That is not yours to end." });
  const column = recipient && !caster ? "dismissed_at" : "ended_at";
  await db.query(`UPDATE character_effects SET ${column} = now()
                   WHERE id = $1 AND ended_at IS NULL AND dismissed_at IS NULL`, [id]);
  await logEvent(e.character_id, req.user.id,
    recipient && !caster ? "effect.dismissed" : "effect.ended", { effectId: id, label: e.label });
  res.json({ ok: true });
});

// Concentration broke. Every row that one cast made ends together, wherever it landed — which is
// the only reason the group id exists.
app.post("/api/effects/concentration/:group/end", requireUser, async (req, res) => {
  const group = String(req.params.group || "").slice(0, 60);
  const { rows } = await db.query(
    `UPDATE character_effects SET ended_at = now()
      WHERE concentration_group = $1 AND from_user_id = $2 AND ended_at IS NULL
      RETURNING id, character_id, label`, [group, req.user.id]);
  for (const r of rows)
    await logEvent(r.character_id, req.user.id, "effect.ended", { effectId: r.id, label: r.label, group });
  res.json({ ended: rows.length });
});

// What this character still has out on other people, so a caster can see their own concentration
// and end it without hunting for whoever is carrying it.
app.get("/api/characters/:id/effects/out", requireUser, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });
  const { rows } = await db.query(
    `SELECT e.concentration_group, e.label, min(e.granted_at) AS granted_at,
            count(*)::int AS rows_out, string_agg(DISTINCT c.name, ', ') AS on_whom
       FROM character_effects e JOIN characters c ON c.id = e.character_id
      WHERE e.from_character_id = $1 AND e.ended_at IS NULL AND e.dismissed_at IS NULL
        AND e.applied_at IS NULL
      GROUP BY e.concentration_group, e.label ORDER BY min(e.granted_at) DESC`, [row.id]);
  res.json({ out: rows.map(r => ({ group: r.concentration_group, label: r.label,
    onWhom: r.on_whom, count: r.rows_out, grantedAt: r.granted_at })) });
});

// ── The compendium the DM imported ──────────────────────────────────────
// The SRD ships as files under sheet/data/ because it is openly licensed. Everything else lives
// HERE, in the database, and never in the git repo — the requirements forbid bundling copyrighted
// non-SRD material (CS-085), and this app is public. A DM who owns the books can put their content
// into their own deployment without it ever being redistributed from this repository.
// `kind` and `summary` exist because a DM who imports their books turns this into megabytes. The
// sheet asks for one kind at a time, so opening the spell list does not also download two thousand
// items; the Admin page asks for the summary, because a catalogue listing needs names and counts and
// never the entries themselves. Without them, every page load pulled the whole library.
app.get("/api/compendium", requireUser, async (req, res) => {
  const kind = String(req.query.kind || "");
  if (kind && !COMPENDIUM_KINDS.includes(kind))
    return res.status(400).json({ error: "Not a kind this compendium keeps." });
  const summary = req.query.summary === "1";
  const cols = summary ? "id, kind, name, source, ruleset" : "id, kind, name, source, ruleset, data";
  const { rows } = await db.query(
    `SELECT ${cols} FROM compendium_entries
      WHERE retired = false ${kind ? "AND kind = $1" : ""} ORDER BY kind, name`,
    kind ? [kind] : []);
  res.json({ entries: rows.map(r => (summary ? r : { ...r, data: safeJson(r.data) })) });
});

// Importing a whole collection — the books a DM owns, converted offline by
// `sheet/tools/build-compendium.mjs` and uploaded in batches from the Admin page.
//
// WHY NOT THE XML ROUTE BELOW. A class is spread across books: the Player's Handbook carries the
// whole Fighter and Xanathar's carries only the archetypes it adds. Posted file by file they land as
// five separate Fighters, four of them with no hit die. The tool merges them first, so what arrives
// here is already one entry per thing — which is also why this takes entries rather than XML.
//
// Batched because the request body is capped and a single statement writing three thousand rows is
// a bad bet against a hosted database. Each batch is its own transaction-free upsert, and the whole
// thing is idempotent: re-uploading the same bundle rewrites the same rows and changes no counts.
const BUNDLE_JSON = express.json({ limit: "8mb" });
const MAX_BATCH = 500;
app.post("/api/compendium/import-bundle", requireUser, requireDm, BUNDLE_JSON, async (req, res) => {
  const entries = Array.isArray(req.body?.entries) ? req.body.entries : null;
  if (!entries) return res.status(400).json({ error: "Send a batch of entries." });
  if (entries.length > MAX_BATCH)
    return res.status(400).json({ error: `At most ${MAX_BATCH} entries in one batch.` });

  const clean = [];
  for (const e of entries) {
    if (!e || !COMPENDIUM_KINDS.includes(e.kind)) continue;
    const name = String(e.name || "").trim().slice(0, 120);
    if (!name || !e.data || typeof e.data !== "object") continue;
    clean.push([e.kind, name, String(e.source || req.body?.source || "Imported").slice(0, 80),
      JSON.stringify(e.data), req.user.id]);
  }
  if (!clean.length) return res.status(400).json({ error: "Nothing in that batch was readable." });

  // One statement per batch rather than one per entry: three thousand round trips to Railway is the
  // difference between a few seconds and a few minutes.
  const values = clean.map((_, i) =>
    `($${i * 5 + 1},$${i * 5 + 2},$${i * 5 + 3},$${i * 5 + 4},$${i * 5 + 5})`).join(",");
  await db.query(
    `INSERT INTO compendium_entries (kind, name, source, data, added_by) VALUES ${values}
     ON CONFLICT (kind, name, source, version) DO UPDATE SET data = EXCLUDED.data, retired = false`,
    clean.flat());

  res.json({ written: clean.length, skipped: entries.length - clean.length });
});

// What the library holds now, by kind. The Admin page reads it after an upload to report the whole
// import rather than its last batch, and it is cheap enough to ask for at any time.
app.get("/api/compendium/counts", requireUser, requireDm, async (req, res) => {
  const { rows } = await db.query(
    `SELECT kind, count(*)::int AS n FROM compendium_entries WHERE retired = false GROUP BY kind`);
  const counts = Object.fromEntries(rows.map(r => [r.kind, r.n]));
  res.json({ counts, total: Object.values(counts).reduce((a, b) => a + b, 0) });
});

// Preview first, then commit — an import that silently replaced a class would be the worst kind of
// surprise. The same XML posted twice with commit is harmless: each entry upserts by its own name.
const IMPORT_JSON = express.json({ limit: "8mb" });
app.post("/api/compendium/import", requireUser, requireDm, IMPORT_JSON, async (req, res) => {
  const xml = String(req.body?.xml || "");
  if (xml.length < 20) return res.status(400).json({ error: "That is not a compendium." });
  const source = String(req.body?.source || "Imported").slice(0, 80);

  let parsed;
  try { parsed = convertCompendium(xml); }
  catch { return res.status(400).json({ error: "That XML could not be read." }); }

  const counts = Object.fromEntries(COMPENDIUM_KINDS.map(k => [k, parsed[k].length]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (!total) return res.status(400).json({ error: "Nothing in that file was a race, class, background, feat, spell or item." });
  if (!req.body?.commit) {
    return res.json({ preview: true, counts, total,
      sample: COMPENDIUM_KINDS.flatMap(k => parsed[k].slice(0, 3).map(e => `${k}: ${e.name}`)).slice(0, 12) });
  }

  // Monsters are dropped by the parser, so nothing here can be a stat block.
  let written = 0;
  for (const kind of COMPENDIUM_KINDS) {
    for (const entry of parsed[kind]) {
      await db.query(
        `INSERT INTO compendium_entries (kind, name, source, data, added_by)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (kind, name, source, version)
         DO UPDATE SET data = EXCLUDED.data, retired = false`,
        [kind, String(entry.name).slice(0, 120), source, JSON.stringify(entry), req.user.id]);
      written++;
    }
  }
  res.json({ imported: written, counts, source });
});

// ═══════════════════════════════════════════════════════════
//  INITIATIVE — the fight on the table
// ═══════════════════════════════════════════════════════════
// One board, two faces. The DM's is the whole fight; a player's is the running order and nothing
// else — and the difference is made HERE, not by hiding rows in the page. A hidden row in the markup
// is one Inspect away from the ambush it was hiding, and the player view is meant to be left open on
// a screen in the room all evening.
//
// WHAT IS STORED is the DM's board: one row, `init_state`, holding the whole fight as JSON. One
// writer, whole writes, no part of it ever queried on its own.
//
// WHAT A PC CONTRIBUTES to it is three things — their character id, their initiative, and whether
// they are on screen. Their hit points, AC, portrait, conditions and both Exhaustions are read live
// from `characters` on every poll, through the same `partyCard` the Admin board uses. So the number
// on the DM's screen, the number on the player's own sheet and the word on the television cannot
// disagree, and a fight that ran long never leaves a stale copy of somebody's hit points behind.
const INIT_MAX = 60;                 // combatants on one board
const INIT_IMG_MAX = 160_000;        // one portrait as a data URL — roughly 120kb of image
// A portrait is either a plate this app already serves or a picture the DM dropped on the page,
// which the browser downscales before it is ever sent. An arbitrary remote URL is NOT accepted: the
// player view hangs on a screen in the room, and it has no business fetching from anywhere else.
const INIT_IMG_OK = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
// Twelve portraits is a bigger body than the 20kb the global parser allows, so this route brings its
// own — and is named in BRINGS_OWN_PARSER above, or the global one would answer first and 413 it.
const INIT_JSON = express.json({ limit: "4mb" });

const initBlank = () => ({
  round: 0, turnId: "", inCombat: false, fightId: "",
  // Whether this board is the table's clock. On by default — that is the point of it — and a
  // switch rather than a rule, because a DM running a fight on paper should be able to stop it
  // writing to seven character sheets.
  clock: true,
  // What the room is allowed to see. Hit points as WORDS is the default because a number on the wall
  // tells the table exactly how many rounds are left in the boss.
  show: { portraits: true, ac: true, hp: "words", conditions: true,
          splash: true, splashNpc: true, stats: true },
  combatants: [],
});

async function loadInit() {
  const { rows } = await db.query("SELECT data, updated_at FROM init_state WHERE id = 1");
  let state = initBlank();
  if (rows[0]) { try { state = { ...state, ...JSON.parse(rows[0].data) }; } catch { /* keep blank */ } }
  return state;
}
async function saveInit(state) {
  await db.query(
    `INSERT INTO init_state (id, data, updated_at) VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [JSON.stringify(state)]);
}

const iNum = (v, lo, hi, dflt = 0) =>
  Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : dflt;
const iStr = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const iId = v => iStr(v, 40).replace(/[^\w.:-]/g, "") || randomBytes(6).toString("hex");

// ── What a condition IS ─────────────────────────────────────
// It began as a name and the round it dies on, which is all a chip needs to say "Prone". But a
// condition does something, and what it does is the thing a fight forgets: Restrained is
// disadvantage on its attacks and its Dexterity saves, Ablaze is damage at the start of every turn,
// Banished is a save at the end of each one. So a condition carries its TEETH, in the character
// sheet's own effect vocabulary — which is what lets one applied to a player become real rows on
// their sheet rather than a word the DM has to remember to enforce.
//
// `rounds: null` is still "until somebody says otherwise", which is most of them: nothing in 5e's
// text says how long Blinded lasts, because the effect that applied it does.
const COND_EFFECT_KINDS = ["modifier", "advantage", "disadvantage"];
const MOD_TARGET_SET = new Set(rules.MOD_TARGET_IDS);
const COND_TICK_WHEN = ["start", "end"];
const COND_SAVE_WHEN = ["startOfTurn", "endOfTurn"];
const COND_EFFECTS_MAX = 6;

// One typed effect. Pointed at the engine's own target list, because a condition that granted a row
// the sheet does not have could never land on a player — and the only defence is that there is one
// list (see the note at `rules.MOD_TARGET_IDS`).
function cleanCondEffects(list) {
  return (Array.isArray(list) ? list : []).slice(0, COND_EFFECTS_MAX).map(e => {
    const kind = COND_EFFECT_KINDS.includes(e?.kind) ? e.kind : "modifier";
    const target = iStr(e?.target, 40);
    if (!MOD_TARGET_SET.has(target)) return null;
    // Advantage has no amount — the second d20 is the amount.
    if (kind !== "modifier") return { kind, target };
    const amount = iNum(e?.amount, -targets.MOD_AMOUNT_MAX, targets.MOD_AMOUNT_MAX, 0);
    return amount ? { kind, target, amount } : null;
  }).filter(Boolean);
}

// Damage at the start or the end of its turns. `dice` empty is deliberate and common: Ablaze burns
// for whatever lit it, so the catalogue says fire-at-the-start and the board asks for the number
// when it is applied rather than inventing one.
function cleanCondTick(t) {
  if (!t || typeof t !== "object") return null;
  const dice = targets.cleanDice(t.dice) || "";
  const dtype = iStr(t.dtype, 20).toLowerCase();
  return { dice, dtype: rules.DAMAGE_BY_ID[dtype] ? dtype : "",
           when: COND_TICK_WHEN.includes(t.when) ? t.when : "start" };
}

// The throw to shake it off. Which throw and against what DC belong to the Cognition that threw it,
// not to the condition, so both may be blank — and a blank one still earns its keep: the board
// reminds the DM to call for a save it cannot name.
function cleanCondSave(s) {
  if (!s || typeof s !== "object") return null;
  const ability = iStr(s.ability, 8).toLowerCase();
  return { ability: rules.ABILITIES.includes(ability) ? ability : "",
           dc: iNum(s.dc, 0, 40, 0),
           when: COND_SAVE_WHEN.includes(s.when) ? s.when : "endOfTurn" };
}

// A condition as it sits on a row. The teeth are COPIED here from the library entry rather than
// looked up by id, the same way a library creature's numbers are copied onto the board: the fight
// has to go on meaning what it meant after the entry is edited, and a condition typed in for one
// monster never had an entry to point at.
function cleanInitConditions(list) {
  return (Array.isArray(list) ? list : []).slice(0, 12).map(c => ({
    name: iStr(c?.name, 40),
    rounds: c?.rounds == null ? null : iNum(c.rounds, 1, 99, 1),
    // Which library entry it came from, for the dialog's rules text — 0 for one typed in by hand.
    defId: iNum(c?.defId, 0, 10 ** 9, 0),
    effects: cleanCondEffects(c?.effects),
    tick: cleanCondTick(c?.tick),
    save: cleanCondSave(c?.save),
  })).filter(c => c.name);
}

// What the conditions on a row do to a number the board actually HOLDS. That is AC and the save DC
// and nothing else: `speed` and `maxHp` are in the vocabulary because a character sheet has them,
// and a monster on this board does not.
//
// A PC's row is not touched by this. Their AC comes from their own sheet, where the condition landed
// as a real effect row — applying it again here would charge them twice for the same Restrained.
const condModifier = (conds, target) => (conds || []).reduce((n, c) =>
  n + (c.effects || []).reduce((s, e) =>
    s + (e.kind === "modifier" && e.target === target ? e.amount : 0), 0), 0);

// The two the board holds, as they stand right now. Never below zero: a monster carrying four
// stacks of something is not easier to hit than one that cannot be missed.
const condAcNow = r => (r.ac == null ? null : Math.max(0, r.ac + condModifier(r.conditions, "ac")));
const condDcNow = r => (r.dc == null ? null : Math.max(0, r.dc + condModifier(r.conditions, "saveDc")));

// ── What a turn is made of ──────────────────────────────────
// Action · Bonus Action · Movement · Reaction, in that order, which is the order a turn is spent in
// and the order the icons sit in on the row.
//
// MOVEMENT IS THE BOARD'S OWN, for everybody. The character sheet's turn tracker counts an Action, a
// Bonus Action, a Reaction and whatever has been granted on top — `rules.TURN_KINDS` — and moving
// was never one of them, because the sheet tracks what you SPEND and a speed is a distance. So the
// boot is a mark the DM makes, it lives on the board beside the creature, and it never reaches
// anybody's sheet. The other three on a player's row ARE their sheet's; see `partyCard`.
const TURN_SLOTS = ["action", "bonus", "move", "reaction"];
const cleanTurn = t => Object.fromEntries(TURN_SLOTS.map(k => [k, iNum(t?.[k], 0, 9, 0)]));

// A monster has one of each — until it hasn't. This was a constant at first, on the grounds that a
// creature acting twice a round is a boss with two TURNS, which this board already models: it sits
// in the order twice and gets a fresh economy at each of them. That is true of a dragon and it is
// NOT true of a monster the enemy caster has just hasted, or of one written with two Reactions. So
// the allowance belongs to the creature, like its AC.
//
// Zero is allowed and is worth having: an ooze with no Reaction, a thing rooted to the floor with
// no Movement. A slot at zero is not drawn at all, so those rows carry three icons rather than a
// dead one. A PC's three are their sheet's and are not settable from here.
const MON_ALLOW = { action: 1, bonus: 1, move: 1, reaction: 1 };
const cleanTurnMax = t => Object.fromEntries(
  TURN_SLOTS.map(k => [k, iNum(t?.[k], 0, 4, MON_ALLOW[k])]));

// The economy of one resolved row, wherever its halves came from. A PC's three are their sheet's
// and their movement is the board's; a monster's four are all the board's.
function econOf(r) {
  if (r.kind === "event") return null;
  const move = r.turn?.move || 0;
  if (r.kind !== "pc") {
    const allow = cleanTurnMax(r.turnMax);
    const used = cleanTurn(r.turn);
    // Lowering an allowance below what has already been spent would leave a pip reading "2 of 1",
    // so what is spent is capped by what is allowed wherever the two are read together.
    for (const k of TURN_SLOTS) used[k] = Math.min(used[k], allow[k]);
    return { allow, used };
  }
  const t = r.sheetTurn || {};
  const a = t.allow || {}, u = t.used || {};
  return {
    allow: { action: a.action ?? 1, bonus: a.bonus ?? 1, move: 1, reaction: a.reaction ?? 1 },
    used: { action: u.action || 0, bonus: u.bonus || 0, move, reaction: u.reaction || 0 },
  };
}

// A counter is a number the DM keeps on a monster and WHAT IT MEANS beside it — legendary
// resistances left, charges on a relic, how many cultists are still chanting. Free-form on purpose:
// the thing a fight needs counted is different every fight, and a fixed list would be wrong by the
// second session. `max` is optional and only decides whether it draws as pips or a number.
function cleanCounters(list) {
  return (Array.isArray(list) ? list : []).slice(0, 10).map(c => ({
    id: iId(c?.id),
    name: iStr(c?.name, 28),
    n: iNum(c?.n, 0, 999, 0),
    max: c?.max == null || c?.max === "" ? null : iNum(c.max, 1, 99, 1),
    why: iStr(c?.why, 160),
    // Whether the ROOM's screen carries this one. Off by default, and deliberately so: most of what
    // a board counts is the DM's own bookkeeping — how many cultists are left to chant, how many
    // times it has eaten — and belongs on his side of the table. A Break Gauge or a breath pool is
    // the exception that matters, because a gauge the party cannot see is a gauge they cannot aim
    // at. So it is revealed one counter at a time, by the same kind of click that reveals an AC.
    show: !!c?.show,
  })).filter(c => c.name);
}

// The two switches a monster can have thrown. Both are OPTIONAL and both are null for almost every
// row on the board — a Glassling is five boxes and stays five boxes.
//
// A boss is the creature the fight is about: resistances it burns to refuse a save, phases it
// passes through, and turns — because a thing that acts twice a round is the whole shape of that
// fight and writing it in as two monsters loses that they share one pool of hit points.
function cleanBoss(b) {
  if (!b || typeof b !== "object") return null;
  const turns = iNum(b.turns, 1, 4, 1);
  return {
    legendary: iNum(b.legendary, 0, 9, 0),          // left
    legendaryMax: iNum(b.legendaryMax, 0, 9, 0),
    phases: iNum(b.phases, 1, 9, 1),
    phase: Math.min(iNum(b.phase, 1, 9, 1), iNum(b.phases, 1, 9, 1)),
    turns,
    // One initiative per EXTRA turn. The first turn is the combatant's own `init`.
    inits: Array.from({ length: turns - 1 }, (_, i) => {
      const v = Array.isArray(b.inits) ? b.inits[i] : null;
      return v == null || v === "" ? null : iNum(v, -20, 999, 0);
    }),
  };
}

// A Nightmare is a Denizen corrupted by Vile Emotions (Worldbuilding/Races/Nightmares.md). What the
// board tracks is what the table plays against: which emotions it is made of, and how many roots
// are still in the ground.
const VILE_EMOTIONS = [
  "Absurdity", "Anxiety", "Apathy", "Deceit", "Despair", "Desperation", "Doubt", "Evasion",
  "Greed", "Hate", "Hypocrisy", "Inferiority", "Jealousy", "Loneliness", "Obsession", "Prejudice",
  "Rashness", "Regret", "Revenge", "Scorn", "Shame", "Slander", "Vanity", "Zealotry",
];
const NIGHTMARE_GRADES = ["Demi-Nightmare", "Nightling", "Recurring Nightmare", "Primordial Nightmare"];

function cleanNightmare(n) {
  if (!n || typeof n !== "object") return null;
  const roots = iNum(n.roots, 0, 12, 0);
  return {
    grade: NIGHTMARE_GRADES.includes(n.grade) ? n.grade : "",
    emotions: (Array.isArray(n.emotions) ? n.emotions : [])
      .filter(e => VILE_EMOTIONS.includes(e)).slice(0, 6),
    roots,
    rootsMax: Math.max(roots, iNum(n.rootsMax, 0, 12, roots)),
  };
}

// A Reverian is not a creature but an OVERLAY — `stat blocks/Reverian Templates.md`: you never build
// one, you take something that existed and apply what remembering it did to it. Two of its numbers
// belong on a board, and the rest belong on the stat block:
//
//   RENOWN, because it is not fixed. Renown is a belief, so it answers to a better-held one, and a
//   party that asserts the truer, smaller memory and makes it land knocks it down by one on the
//   spot. That is a thing that happens mid-fight, which is the definition of something the board
//   tracks. `renownMax` is where it started, so the row can show how far it has been argued down.
//
//   SUBTRACTION, because it is the easiest thing in the system to miss: the first time it drops
//   below half its Detail, and again below a quarter, it permanently loses a trait. `subtracted`
//   holds which of those two the DM has already paid, so the row can stop asking once it has.
//   A Shadow has nothing left to take and never pays either.
const REVERIAN_RENOWN = ["Remembered", "Storied", "Legendary", "Mythic"];

function cleanReverian(r) {
  if (!r || typeof r !== "object") return null;
  const renown = iNum(r.renown, 1, 4, 1);
  return {
    renown,
    renownMax: Math.max(renown, iNum(r.renownMax, 1, 4, renown)),
    shadow: !!r.shadow,
    subtracted: (Array.isArray(r.subtracted) ? r.subtracted : [])
      .filter(x => x === "half" || x === "quarter")
      .filter((x, i, a) => a.indexOf(x) === i).slice(0, 2),
  };
}

// A Grimm on a MONSTER. Enemies bearing one is established — Hollowing seals "their Grimm Slots"
// and Night gives "any Grimm it bears" a slot back — and what the table needs tracked is the same
// thing a player's screen tracks: how many of its Slots are left.
//
// The slot count follows the campaign's own rule by stage (Grimm Slots.md, and GRIMM_SLOTS_BY_STAGE
// above, which the Companion and the sheet already share), and stays editable because an enemy
// Grimm need not be built the way a player's is. The name is typed rather than picked: a Grimm an
// enemy bears is not necessarily one of the party's eight.
function cleanMonsterGrimm(g) {
  if (!g || typeof g !== "object") return null;
  const stage = GRIMM_STAGES.includes(g.stage) ? g.stage : "awakened";
  const total = iNum(g.total, 0, 20, GRIMM_SLOTS_BY_STAGE[stage] ?? 0);
  return {
    name: iStr(g.name, 40),
    stage, total,
    left: Math.min(total, iNum(g.left, 0, 20, total)),
  };
}

function cleanCombatant(c) {
  const kind = c?.kind === "pc" ? "pc" : c?.kind === "event" ? "event" : "npc";
  const base = {
    id: iId(c?.id), kind,
    // The initiative itself. `null` is "has not rolled yet" and sorts to the bottom, which is what
    // a reinforcement that just walked in actually is.
    init: c?.init == null || c?.init === "" ? null : iNum(c.init, -20, 999, 0),
    initMod: iNum(c?.initMod, -20, 20, 0),
    hidden: !!c?.hidden,
    note: iStr(c?.note, 400),
  };
  // A PC is a POINTER. Nothing about their sheet is copied in, so nothing about it can go stale.
  // `turn` is the exception that proves it: only the MOVEMENT in it is the board's, and the three
  // beside it on the row are read live from the sheet every poll.
  if (kind === "pc") return { ...base, charId: iNum(c?.charId, 1, 10 ** 9, 0), turn: cleanTurn(c?.turn) };

  // An EVENT is a place in the order that is not a creature: the lair acting, a fuse burning down,
  // the tide coming in, the gate opening on 20. A number and a line of text, and nothing else —
  // no hit points to take, nothing to roll for it, nothing to hit. It takes its turn like anybody
  // and the DM reads it out. `hidden` still works, so one the table should not see yet is kept off
  // the room's screen the same way a monster is.
  if (kind === "event") return { ...base, name: iStr(c?.name, 160) || "Event", initMod: 0 };

  const img = String(c?.img || "");
  return {
    ...base,
    name: iStr(c?.name, 60) || "Unnamed",
    img: img.length <= INIT_IMG_MAX && INIT_IMG_OK.test(img) ? img
       : /^\/?(sheet|grimms|resources)\//.test(img) ? iStr(img, 300) : "",
    hpMax: iNum(c?.hpMax, 0, 99_999, 0),
    hp: iNum(c?.hp, -999, 99_999, 0),
    tempHp: iNum(c?.tempHp, 0, 9_999, 0),
    ac: c?.ac == null || c?.ac === "" ? null : iNum(c.ac, 0, 99, 10),
    dc: c?.dc == null || c?.dc === "" ? null : iNum(c.dc, 0, 99, 10),
    conditions: cleanInitConditions(c?.conditions),
    // All four of a monster's are the board's own — it has no sheet to keep them on — and so is
    // how many of each it gets. `turnMax` travels with the creature into the library and out of a
    // lineup, because two Reactions is a fact about the monster; `turn` is what it has spent in
    // THIS fight, and that is reset wherever one is brought in fresh.
    turn: cleanTurn(c?.turn),
    turnMax: cleanTurnMax(c?.turnMax),
    counters: cleanCounters(c?.counters),
    boss: cleanBoss(c?.boss),
    nightmare: cleanNightmare(c?.nightmare),
    reverian: cleanReverian(c?.reverian),
    grimm: cleanMonsterGrimm(c?.grimm),
    // Whether THIS creature's AC and save DC are shown to the room — the moment the table has
    // worked a number out and the DM confirms it, rather than a setting that answers for every
    // monster in the fight at once.
    //
    // AC starts revealed because that is what the board has always done when `show.ac` is on, and
    // a switch that silently hid every monster's AC would be a change nobody asked for. A DC starts
    // hidden: the room has never been shown one, and it is the more useful thing to make them earn.
    showAc: c?.showAc !== false,
    showDc: !!c?.showDc,
    // Which library creature this row IS a copy of, when it came from there. Only the id: the
    // entry's splash art is fetched by it, so the pictures never ride in the board's own save.
    // 0 for a monster typed in by hand, which has no entry and so no art to find.
    libId: iNum(c?.libId, 0, 10 ** 9, 0),
    // Not "deleted": a monster that went down is part of the fight's history until the fight ends,
    // and it may well stand back up.
    down: !!c?.down,
  };
}

function cleanInit(body) {
  const s = body && typeof body === "object" ? body : {};
  const show = s.show && typeof s.show === "object" ? s.show : {};
  const seen = new Set();
  return {
    round: iNum(s.round, 0, 999, 0),
    turnId: iStr(s.turnId, 48),
    inCombat: !!s.inCombat,
    // Which fight this is. Every "start the fight" mints a new one, and a sheet that sees an id it
    // has not seen before knows the counter it is holding belongs to a fight that is over.
    fightId: iStr(s.fightId, 24),
    clock: s.clock !== false,
    show: {
      portraits: show.portraits !== false,
      ac: show.ac !== false,
      // `show.dc` was stored here and read by NOTHING — the room could never show a save DC at all.
      // Retired rather than left looking like a switch: a DC is now revealed per creature, on the
      // row, by the same click that reveals its AC.
      hp: ["words", "numbers", "none"].includes(show.hp) ? show.hp : "words",
      conditions: show.conditions !== false,
      // The master over every counter a row has revealed, exactly as `ac` is the master over every
      // AC. On by default, since a counter is hidden until its own chip says otherwise — this is
      // the one switch that takes the lot back off the wall without touching twelve rows.
      counters: show.counters !== false,
      splash: show.splash !== false,
      // A switch of its own, because the party's paintings and the monsters' are not the same
      // decision: a DM may want the party raised on the wall and the monster left a silhouette.
      splashNpc: show.splashNpc !== false,
      stats: show.stats !== false,
    },
    combatants: (Array.isArray(s.combatants) ? s.combatants : []).slice(0, INIT_MAX)
      .map(cleanCombatant)
      // Two rows with one id would be one row the DM cannot damage separately — the thing that
      // happens the moment somebody adds four Glasslings by copying a row.
      .filter(c => !seen.has(c.id) && seen.add(c.id)),
  };
}

// How hurt something is, in a word. The player view says this instead of a number, because a number
// on the wall tells the table how many rounds are left in the boss — which is the DM's to reveal by
// describing it, not the tool's to leak by arithmetic.
function hpWord(hp, max) {
  if (hp <= 0) return "Down";
  if (!max || hp >= max) return "Unhurt";
  const f = hp / max;
  if (f >= 0.75) return "Grazed";
  if (f >= 0.5) return "Hurt";
  if (f >= 0.25) return "Bloodied";
  return "Reeling";
}

// The board resolved: every combatant with the numbers that are true right now, in turn order.
// Both faces are built from this one list, so they can never disagree about whose turn it is.
function initRows(state, party) {
  const byId = new Map((party || []).map(p => [p.id, p]));
  const rows = state.combatants.map(c => {
    if (c.kind !== "pc") return { ...c, player: "", econ: econOf(c) };
    const p = byId.get(c.charId);
    // A character that was archived, or a player who left, leaves a row with nothing behind it.
    // It is shown as a stub rather than dropped: silently losing somebody from the order mid-fight
    // is worse than a row the DM can see and remove.
    if (!p) return { ...c, name: "(gone)", gone: true, hp: 0, hpMax: 0, tempHp: 0,
                     ac: null, dc: null, conditions: [], down: false, player: "" };
    return {
      ...c,
      name: p.name, player: p.player, level: p.level,
      // The CROP on the row — it is forty pixels square, and a whole painting shrunk into that is
      // a smudge. The uncropped one is what the splash uses when there is no art uploaded.
      img: p.portrait || p.portraitArt || "",
      artFull: p.portraitArt || p.portrait || "",
      hp: p.hp, hpMax: p.maxHp, tempHp: p.tempHp,
      ac: p.ac, dc: p.saveDc, initMod: p.initiative,
      conditions: (p.conditions || []).map(x => ({ name: typeof x === "string" ? x : iStr(x?.name, 40),
                                                   rounds: null })).filter(x => x.name),
      down: p.hp <= 0,
      // Three of the four from their sheet, the movement from the board's own row.
      econ: econOf({ ...c, kind: "pc", sheetTurn: p.turn }),
      // What only a PC has, and what the DM wants on the row rather than in another tab.
      wounds: p.wounds, deathSaveDC: p.deathSaveDC, grimm: p.grimm || null,
      exhaustion: p.exhaustion, dreamExhaustion: p.dreamExhaustion,
      dreamExhaustionName: p.dreamExhaustionName,
      fate: p.fate, speed: p.speed, round: p.round, inCombat: p.inCombat,
      art: p.art || { normal: false, hurt: false },
      // What the splash is framed with on the room's screen: their scores, what they can still
      // cast, and the two numbers the table asks for out loud every round.
      abilities: p.abilities, prof: p.prof, passivePerception: p.passivePerception,
      spellSlots: p.spellSlots, slotsReset: p.slotsReset,
      inspiration: (p.inspiration || []).length,
      // Their minions, acting on this turn (CS-118). Carried on the row, never a row of their own.
      minions: p.minions || [],
    };
  });
  // Highest first; nobody who has not rolled yet is above somebody who has; ties keep the order the
  // DM put them in, which is how a tie is settled at a table — by the DM saying so.
  return initTurns(rows).sort((a, b) =>
    (a.init == null) - (b.init == null) || (b.init ?? 0) - (a.init ?? 0) ||
    (b.initMod ?? 0) - (a.initMod ?? 0) || String(a.name).localeCompare(String(b.name)) ||
    a.slot - b.slot);
}

// A boss that acts more than once a round sits in the order more than once. The extra places are
// SLOTS of the same creature, not copies of it: `id#1`, carrying the same hit points, the same
// conditions and the same counters, with an initiative of their own. Damage typed on any of them
// lands on the one monster — which is the whole reason this is not just two rows the DM adds by
// hand and then has to keep level with each other.
function initTurns(rows) {
  const out = [];
  for (const r of rows) {
    const turns = r.kind === "pc" ? 1 : Math.max(1, r.boss?.turns || 1);
    out.push({ ...r, baseId: r.id, slot: 0, slots: turns });
    for (let i = 1; i < turns; i++)
      out.push({ ...r, id: `${r.id}#${i}`, baseId: r.id, slot: i, slots: turns,
                 init: r.boss.inits[i - 1] ?? null,
                 // The row that acts; the row that IS the creature keeps the state.
                 conditions: [], counters: [] });
  }
  return out;
}

// What the room sees. Built by LEAVING THINGS OUT of the resolved board, so a thing the DM has not
// revealed was never in the response at all.
function initPlayerView(state, party, libArt = new Map()) {
  const rows = initRows(state, party).filter(r => !r.hidden);
  const show = state.show;
  return {
    round: state.round, inCombat: state.inCombat, turnId: state.turnId,
    show: { portraits: show.portraits, ac: show.ac, conditions: show.conditions, hp: show.hp,
            counters: show.counters !== false,
            splash: show.splash !== false, splashNpc: show.splashNpc !== false,
            stats: show.stats !== false },
    // An event is a place in the order, not a creature: a number and a line of text. Everything the
    // other rows carry — a face, hit points, AC, conditions — is absent rather than empty, so the
    // room can draw it as the rule it is instead of a combatant with nothing in it.
    order: rows.map(r => r.kind === "event" ? {
      id: r.id, kind: "event", name: r.name, player: "",
      init: r.init, down: false, img: "", slot: 0, slots: 1,
      splash: null, full: "", stats: null, wounds: 0, bloodied: false,
      ac: null, hp: null, conditions: [], counters: [],
    } : ({
      id: r.id, kind: r.kind, name: r.name, player: r.kind === "pc" ? r.player : "",
      init: r.init, down: r.down,
      img: show.portraits ? r.img : "",
      // Which of its turns this is, for a boss that acts more than once. The room is told, because
      // a creature that comes round twice looks like a mistake on the screen otherwise.
      slot: r.slot || 0, slots: r.slots || 1,
      // The splash for the moment their turn comes up: a character id the room's screen can ask for
      // a picture by, never the picture itself. The room asks for one image per turn instead of
      // carrying eight of them in every four-second poll.
      splash: r.kind === "pc" && show.splash !== false && (r.art?.normal || r.art?.hurt)
        ? { id: r.charId, hurt: !!r.art.hurt, normal: !!r.art.normal,
            // The point it changes picture. Juan's number: under a tenth of their maximum.
            bloodied: r.hpMax ? r.hp <= r.hpMax * 0.1 : false }
        // A monster's painting hangs on its LIBRARY entry, so what the room is given is that
        // entry's id. One image fetched per turn, cached by the browser, and nothing of the picture
        // in this four-second poll. With no art — or the monster switch off — this stays null and
        // the room falls back to framing its row portrait as a bust, which is what it did before.
        : r.kind === "npc" && show.splash !== false && show.splashNpc !== false
          && r.libId && libArt.has(r.libId)
        ? { lib: r.libId, normal: !!libArt.get(r.libId).normal, hurt: !!libArt.get(r.libId).hurt,
            // The same half-hit-points line its row calls Bloodied — and, like `bloodied` below,
            // not acted on when monster hit points are hidden, or the colour of a picture would
            // answer the question the words are refusing to.
            bloodied: show.hp !== "none" && r.hpMax ? r.hp <= r.hpMax * 0.5 : false }
        : null,
      // With nothing uploaded, the full painting behind their plate stands in, so a party that has
      // plates has this working before anybody paints anything.
      full: r.kind === "pc" && show.splash !== false ? (r.artFull || "") : "",
      // The plate under the splash. A PC's own numbers, which are on their sheet anyway — this is
      // the same information the table reads out loud, put where the room can see it.
      stats: r.kind === "pc" && show.stats !== false ? {
        level: r.level, speed: r.speed, pp: r.passivePerception, prof: r.prof,
        dc: r.dc, ac: r.ac,
        abilities: Object.fromEntries(Object.entries(r.abilities || {})
          .map(([k, a]) => [k, { score: a.score, mod: a.mod }])),
        slots: r.spellSlots || {}, slotsReset: r.slotsReset || "long",
        // Their Grimm pool, beside the spell slots it sits beside on their own sheet. Read-only
        // here as everywhere else on this board — the player spends it on their own screens.
        grimm: r.grimm ? { name: r.grimm.name, stage: r.grimm.stage,
                           left: r.grimm.left, total: r.grimm.total } : null,
        inspiration: r.inspiration || 0,
        exhaustion: r.exhaustion || 0,
        dreamExhaustion: r.dreamExhaustion || 0, dreamExhaustionName: r.dreamExhaustionName || "",
      } : null,
      // A PC's Wounds are theirs and already on their sheet, so the room may as well carry them.
      wounds: r.kind === "pc" ? (r.wounds || 0) : 0,
      // Whether a monster's splash is shown in blood. From HALF its hit points down, which is the
      // same point its row starts saying "Bloodied" — and NOT sent at all when the DM has turned
      // monster hit points off, or the colour of a picture would answer the question the words
      // are refusing to.
      bloodied: r.kind === "npc" && show.hp !== "none" && r.hpMax
        ? r.hp <= r.hpMax * 0.5 : false,
      // A PC's own numbers are theirs and already on their sheet, so the global switch is the whole
      // of it. A MONSTER's are shown only once this one has been revealed — the switch in Room ▾
      // stays the master, so turning it off still hides every one of them at a stroke.
      // A monster's numbers are sent AS A CONDITION HAS LEFT THEM: a creature carrying −2 AC is
      // AC 15 on the wall if it was 17, because the room is being told what to beat. A PC's come
      // from their own sheet, where the condition landed as a real effect, so they are already true.
      ac: r.kind === "pc" ? (show.ac ? r.ac : null)
        : (show.ac && r.showAc ? condAcNow(r) : null),
      dc: r.kind === "pc" ? null : (r.showDc ? condDcNow(r) : null),
      // A PC's own hit points are their business and already on their sheet, so the party is shown
      // in numbers; a monster is shown in a word, or not at all.
      hp: show.hp === "none" ? null
        : r.kind === "pc" ? { hp: r.hp, max: r.hpMax, temp: r.tempHp, word: hpWord(r.hp, r.hpMax) }
        : show.hp === "numbers" ? { hp: r.hp, max: r.hpMax, temp: 0, word: hpWord(r.hp, r.hpMax) }
        : { word: hpWord(r.hp, r.hpMax) },
      conditions: show.conditions ? r.conditions.map(c => c.name) : [],
      // The counters this row has REVEALED, and nothing else — left out rather than sent and hidden,
      // like everything else on this screen. `why` is the DM's note to himself and stays on his
      // board: nobody hovers a television, and the meaning of a gauge the party is chasing is
      // something he says out loud. A revealed counter on an extra turn's slot cannot happen —
      // `initTurns` empties them there, so the gauge hangs on the creature and not on each of its
      // places in the order.
      counters: show.counters !== false
        ? (r.counters || []).filter(c => c.show).map(c => ({ name: c.name, n: c.n, max: c.max }))
        : [],
      // What is left of its turn. On every row, because the question the table asks out loud is
      // "has it used its reaction yet" about the thing in front of them, not about whoever happens
      // to be acting — and a creature the room cannot see is not in this list at all.
      econ: r.econ || null,
      // A player's minions, under them (CS-118). They are the party's, so the party's rules: numbers
      // for hit points, AC by the same switch, a face by the same switch — and nothing a hidden row
      // carries, since a hidden commander is not in this list at all.
      minions: r.kind === "pc" ? (r.minions || []).map(m => ({
        key: m.key, kind: m.kind, name: m.name, elite: !!m.elite, form: m.form || "",
        img: show.portraits ? m.portrait : "",
        hp: show.hp === "none" || m.hp == null ? null : { hp: m.hp, max: m.maxHp, temp: m.tempHp || 0 },
        ac: show.ac ? m.ac : null,
        conditions: show.conditions ? m.conditions : [],
      })) : [],
    })),
  };
}

// The picker used to be served from here: eighteen names built out of `rules.CONDITIONS`, with no
// duration and nothing about what any of them did. It is the CONDITION LIBRARY now — eighty-five
// states with their rules text, their usual duration and their teeth, editable, and asked for on
// its own route rather than riding in a payload the board polls every four seconds.
// See `/api/initiative/conditions`.

// ── Has anything the board draws changed? ──────────────────
// The board used to find out that a player had taken damage by asking for the WHOLE board — the
// party with every card on it, the fight, the campaign's lists — every four seconds, and only every
// twelfth second out of combat. Which is why a number on this screen could sit wrong for ten
// seconds while the player who changed it watched it not move.
//
// This is the cheap question instead: one row of counters, a few dozen bytes, asked about once a
// second. Nothing is fetched unless one of them moved.
//
// WHAT IS IN IT, and why each one: `version` is bumped by every write to a character — the player's
// own save, the board's vitals route, a condition landing — so the SUM of them across the table is
// a stamp that changes whenever any sheet does, and the count catches a character created or
// archived. The effects table has no `updated_at`, so its highest id and the number still open
// stand in: granting one raises the id, ending or dismissing one lowers the count. The unlock rows
// are what the card's "may become 13" is drawn from. The Grimm Slots, the splash art and the fight
// itself keep their own `updated_at`.
//
// It is NOT a hash of the party payload: that would mean building the payload to decide whether to
// send it, which is the work this exists to avoid.
async function boardRev() {
  const { rows } = await db.query(`
    SELECT
      (SELECT coalesce(sum(version), 0) FROM characters WHERE archived = false)        AS cv,
      (SELECT count(*) FROM characters WHERE archived = false)                         AS cn,
      (SELECT coalesce(max(id), 0) FROM character_effects)                             AS fx,
      (SELECT count(*) FROM character_effects
         WHERE ended_at IS NULL AND dismissed_at IS NULL AND applied_at IS NULL)       AS fo,
      (SELECT coalesce(max(id), 0) FROM character_unlocks WHERE consumed_at IS NULL)   AS uk,
      (SELECT count(*) FROM character_unlocks WHERE consumed_at IS NULL)               AS un,
      -- Seconds with their fraction, NOT the timestamp itself: a driver hands a timestamp back as a
      -- Date, which rounds to the millisecond, and two writes inside one millisecond would then
      -- read as no change at all. The epoch keeps the microseconds the database kept.
      (SELECT coalesce(extract(epoch FROM max(updated_at)), 0) FROM grimm_live)         AS gl,
      (SELECT coalesce(extract(epoch FROM max(updated_at)), 0) FROM character_art)      AS ar,
      (SELECT coalesce(extract(epoch FROM max(updated_at)), 0) FROM init_state)         AS st`);
  const r = rows[0] || {};
  return [r.cv, r.cn, r.fx, r.fo, r.uk, r.un, r.gl, r.ar, r.st].join("|");
}

// Asked by the DM's board and by the room's screen alike, about once a second. A player may ask:
// the answer is nine numbers about the table as a whole and tells them nothing they are not already
// shown — and the room's screen is the page that most needs to stop being a second behind.
app.get("/api/initiative/rev", requireUser, async (req, res) => {
  res.json({ rev: await boardRev() });
});

app.get("/api/initiative", requireUser, async (req, res) => {
  // The stamp is taken FIRST, before a word of the board is read, and sent back with it. A write
  // that lands in between then leaves the page holding a stamp older than its data, which costs one
  // extra fetch a second later; taken the other way round it would leave the page holding a stamp
  // NEWER than its data, and the change would never be asked for again. See boardRev.
  const rev = await boardRev();
  const state = await loadInit();
  // `?view=1` asks for the room's face. A player is given it whether they ask or not; the DM asks
  // for it when they open the second screen, and is given THE SAME ONE — so the preview on their
  // laptop is the television, not a drawing of it.
  if (req.user.role !== "dm" || req.query.view === "1") {
    const party = state.combatants.some(c => c.kind === "pc") ? await partyBoard() : [];
    return res.json({ role: req.user.role === "dm" ? "dm" : "player", asRoom: true, rev,
                      view: initPlayerView(state, party, await libArtFor(state)) });
  }
  const party = await partyBoard();
  const { rows: saved } = await db.query(
    "SELECT id, name, updated_at FROM init_encounters ORDER BY lower(name)");
  // The DM is sent the board and the party SEPARATELY and merges them in the page. The player view
  // is sent one resolved list instead, because the merging is where the withholding happens and
  // that must not be a thing a browser is trusted to do.
  res.json({
    role: "dm", state, party, rev,
    // The campaign's own lists, served rather than typed into the page: the Vile Emotions are
    // Vileness.md's twenty-four and the grades are Nightmares.md's, and a second copy in a browser
    // would be wrong the first time either note changes.
    emotions: VILE_EMOTIONS, grades: NIGHTMARE_GRADES, renown: REVERIAN_RENOWN,
    // The Grimm stages and what each is worth in Slots, so the page never keeps a fourth copy.
    grimmStages: GRIMM_STAGES, grimmSlots: GRIMM_SLOTS_BY_STAGE,
    encounters: saved.map(r => ({ id: r.id, name: r.name, updatedAt: r.updated_at })),
  });
});

// The whole board, written whole. There is one writer, so there is no version to race: the DM's
// screen is the truth and the player view only ever reads.
app.put("/api/initiative", requireUser, requireDm, INIT_JSON, async (req, res) => {
  const state = cleanInit(req.body?.state);
  await saveInit(state);
  res.json({ state });
});

// ── The table's clock ───────────────────────────────────────
// Every sheet already counts its own rounds and expires its own timed things through
// `rules.tickTimed` — a modifier that lasts three rounds, a borrowed resistance, an extra Bonus
// Action somebody handed you. What it has never had is anybody telling it that a round went by, so
// in practice the DM says "round three" out loud and seven players remember to press their own
// button. This writes the round onto every sheet at the table instead; each sheet sees it arrive on
// its own poll and runs its own expiry, which keeps the arithmetic where it already lives.
//
// `fightId` is what stops a new fight from quietly setting everybody back. Pressing "start the
// fight" mints one; a sheet that sees an id it has not seen before knows the round it is holding
// belongs to a fight that is finished, ends that one properly — clearing what the last fight left
// running — and starts counting again from one. Without it, the board wrote `round: 1` underneath
// seven sheets that still said round five, and the players only found out when they reloaded.
app.post("/api/initiative/clock", requireUser, requireDm, async (req, res) => {
  const round = iNum(req.body?.round, 0, 999, 1);
  const inCombat = !!req.body?.inCombat;
  const fightId = iStr(req.body?.fightId, 24);
  const { rows } = await db.query(
    "SELECT id, sheet FROM characters WHERE archived = false ORDER BY id");
  const moved = [];
  for (const row of rows) {
    let sheet; try { sheet = JSON.parse(row.sheet || "{}"); } catch { sheet = {}; }
    if (!sheet || typeof sheet !== "object") sheet = {};
    if (sheet.round === round && !!sheet.inCombat === inCombat &&
        (!fightId || sheet.fightId === fightId)) continue;
    sheet.round = round || 1;
    sheet.inCombat = inCombat;
    if (fightId) sheet.fightId = fightId;
    await db.query(
      `UPDATE characters SET sheet = $1, version = version + 1, updated_at = now() WHERE id = $2`,
      [JSON.stringify(sheet), row.id]);
    moved.push(row.id);
  }
  res.json({ round, inCombat, fightId, moved: moved.length });
});

// ── Splash art ──────────────────────────────────────────────
// The picture that comes up on the room's screen when somebody's turn arrives, and the one used
// when they are nearly out. Kept out of the sheet JSON (see `character_art` in db.js) and served as
// BYTES from a route of its own, so the room screen asks for one image per turn and the browser
// caches it — rather than eight data URLs riding in every four-second poll.
const ART_MAX = 900_000;             // one splash, downscaled in the browser before it is sent
const ART_OK = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

app.put("/api/characters/:id/art", requireUser, requireDm, INIT_JSON, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "No such character." });
  const { rows } = await db.query("SELECT id FROM characters WHERE id = $1", [id]);
  if (!rows[0]) return res.status(404).json({ error: "No such character." });

  const read = key => {
    const v = req.body?.[key];
    if (v === null || v === "") return "";                 // cleared on purpose
    if (v === undefined) return undefined;                 // left alone
    const s = String(v);
    if (s.length > ART_MAX || !ART_OK.test(s)) return null; // refused
    return s;
  };
  const normal = read("normal"), hurt = read("hurt");
  if (normal === null || hurt === null)
    return res.status(400).json({ error: "That has to be a PNG, JPEG or WebP under 900kb." });
  if (normal === undefined && hurt === undefined)
    return res.status(400).json({ error: "Nothing to set." });

  await db.query(
    // The empty strings matter: a first upload sets ONE of the two, and the column it does not set
    // is NOT NULL — so the insert writes "" there and the update leaves whatever is already in it.
    `INSERT INTO character_art (character_id, normal, hurt, updated_at)
          VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), now())
     ON CONFLICT (character_id) DO UPDATE
            SET normal = COALESCE($2, character_art.normal),
                hurt   = COALESCE($3, character_art.hurt),
                updated_at = now()`,
    [id, normal === undefined ? null : normal, hurt === undefined ? null : hurt]);
  const { rows: got } = await db.query(
    "SELECT normal <> '' AS has_normal, hurt <> '' AS has_hurt FROM character_art WHERE character_id = $1", [id]);
  res.json({ art: { normal: !!got[0]?.has_normal, hurt: !!got[0]?.has_hurt } });
});

// Anybody signed in may fetch it: it is on the television in the room, and the room is the point.
app.get("/api/characters/:id/art/:kind", requireUser, async (req, res) => {
  const id = Number(req.params.id);
  const kind = req.params.kind === "hurt" ? "hurt" : "normal";
  if (!Number.isInteger(id)) return res.status(404).end();
  const { rows } = await db.query(
    `SELECT ${kind} AS art, updated_at FROM character_art WHERE character_id = $1`, [id]);
  const m = ART_OK.exec(rows[0]?.art || "");
  if (!m) return res.status(404).end();
  const tag = `"${id}-${kind}-${new Date(rows[0].updated_at).getTime()}"`;
  if (req.headers["if-none-match"] === tag) return res.status(304).end();
  res.set("Content-Type", `image/${m[1]}`);
  res.set("Cache-Control", "private, max-age=0, must-revalidate");
  res.set("ETag", tag);
  res.end(Buffer.from(m[2], "base64"));
});

// ── The gallery ─────────────────────────────────────────────
// One pool of uploaded pictures, and four slots per character that point into it: the portrait, the
// full painting behind it, the splash their turn raises on the room's screen, and the splash used
// when they are nearly out. Uploading and assigning were the same act before this, once per slot,
// which is why the same painting had to be sent four times and why none of it could be done unless
// the character happened to be standing in a fight.
//
// The DM uploads and assigns; anybody signed in may FETCH, because a portrait assigned this way
// hangs on the player's own sheet and on the television in the room.
const GALLERY_MAX = 48;              // pictures kept in the pool

app.get("/api/gallery", requireUser, requireDm, async (req, res) => {
  // Never the data: this list is drawn beside seven characters and the pictures are hundreds of
  // kilobytes each. The browser asks for the ones it is about to show, through the route below.
  const { rows } = await db.query(
    `SELECT id, name, width, height, bytes, created_at FROM gallery_images ORDER BY id DESC`);
  res.json({ images: rows.map(r => ({
    id: r.id, name: r.name, width: r.width, height: r.height, bytes: r.bytes,
    url: `/api/gallery/${r.id}`, at: r.created_at,
  })), max: GALLERY_MAX });
});

app.post("/api/gallery", requireUser, requireDm, INIT_JSON, async (req, res) => {
  const data = String(req.body?.data || "");
  if (data.length > ART_MAX || !ART_OK.test(data))
    return res.status(400).json({ error: "That has to be a PNG, JPEG or WebP under 900kb." });

  const { rows: count } = await db.query("SELECT count(*)::int AS n FROM gallery_images");
  if ((count[0]?.n || 0) >= GALLERY_MAX)
    return res.status(400).json({ error: `The gallery holds ${GALLERY_MAX} pictures. Delete one first.` });

  const { rows } = await db.query(
    `INSERT INTO gallery_images (name, data, width, height, bytes, uploaded_by)
          VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, width, height, bytes, created_at`,
    [iStr(req.body?.name, 80), data,
     iNum(req.body?.width, 0, 20000, 0), iNum(req.body?.height, 0, 20000, 0),
     data.length, req.user.id]);
  const r = rows[0];
  res.json({ image: { id: r.id, name: r.name, width: r.width, height: r.height,
                      bytes: r.bytes, url: `/api/gallery/${r.id}`, at: r.created_at } });
});

app.get("/api/gallery/:id", requireUser, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).end();
  const { rows } = await db.query("SELECT data, created_at FROM gallery_images WHERE id = $1", [id]);
  const m = ART_OK.exec(rows[0]?.data || "");
  if (!m) return res.status(404).end();
  // A row in this table is never rewritten, so its id and the moment it arrived are enough to tell
  // one picture from another for as long as it exists.
  const tag = `"g${id}-${new Date(rows[0].created_at).getTime()}"`;
  if (req.headers["if-none-match"] === tag) return res.status(304).end();
  res.set("Content-Type", `image/${m[1]}`);
  res.set("Cache-Control", "private, max-age=0, must-revalidate");
  res.set("ETag", tag);
  res.end(Buffer.from(m[2], "base64"));
});

// Deleting a picture takes it out of the pool and nothing else. A splash was COPIED when it was
// assigned, so the television keeps working; a portrait or a painting was a reference, so the
// characters still wearing it are named back rather than quietly blanked.
app.delete("/api/gallery/:id", requireUser, requireDm, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ error: "No such picture." });
  const url = `/api/gallery/${id}`;
  const { rows: wearing } = await db.query(
    `SELECT name FROM characters WHERE archived = false
       AND (sheet::text LIKE $1 OR sheet::text LIKE $2) ORDER BY name`,
    [`%"portrait":"${url}"%`, `%"fullArt":"${url}"%`]);
  const { rowCount } = await db.query("DELETE FROM gallery_images WHERE id = $1", [id]);
  if (!rowCount) return res.status(404).json({ error: "No such picture." });
  res.json({ deleted: id, wasWornBy: wearing.map(r => r.name) });
});

// ── The four slots ──────────────────────────────────────────
// One call, so that setting a character's pictures is one act with one audit row rather than four
// writes that can half-fail. Each slot takes a gallery URL, a plate path, or "" to clear it.
//
// `portrait` and `fullArt` are stored on the sheet as references. The two splashes are COPIED into
// `character_art`, which is why this reaches for the picture's bytes rather than its id.
const PICTURE_SLOTS = ["portrait", "fullArt", "splash", "hurt"];
const PLATE_PATH = /^img\/(portraits|fullart)\/[A-Za-z0-9._-]+$/;
const GALLERY_PATH = /^\/api\/gallery\/(\d+)$/;

app.put("/api/characters/:id/pictures", requireUser, requireDm, SMALL_JSON, async (req, res) => {
  const row = await loadCharacter(req.params.id, req.user);
  if (!row) return res.status(404).json({ error: "No such character." });

  const want = {};
  for (const slot of PICTURE_SLOTS) {
    const v = req.body?.[slot];
    if (v === undefined) continue;                       // left alone
    const s = String(v ?? "").trim();
    if (s === "") { want[slot] = ""; continue; }         // cleared on purpose
    if (!GALLERY_PATH.test(s) && !PLATE_PATH.test(s))
      return res.status(400).json({ error: "A picture has to come from the gallery or the plates." });
    want[slot] = s;
  }
  if (!Object.keys(want).length) return res.status(400).json({ error: "Nothing to set." });

  // The splashes need the bytes themselves, so every gallery picture named here is read once.
  const bytesFor = {};
  for (const slot of ["splash", "hurt"]) {
    const url = want[slot];
    if (url === undefined || url === "") continue;
    const m = GALLERY_PATH.exec(url);
    if (!m) return res.status(400).json({ error: "A splash has to come from the gallery." });
    const { rows } = await db.query("SELECT data FROM gallery_images WHERE id = $1", [Number(m[1])]);
    if (!rows[0]) return res.status(404).json({ error: "That picture is no longer in the gallery." });
    bytesFor[slot] = rows[0].data;
  }

  const sheet = parseSheet(row);
  const before = { portrait: sheet.portrait ?? "", fullArt: sheet.fullArt ?? "" };
  if (want.portrait !== undefined) sheet.portrait = want.portrait;
  if (want.fullArt !== undefined) sheet.fullArt = want.fullArt;
  if (want.portrait !== undefined || want.fullArt !== undefined)
    await db.query(
      `UPDATE characters SET sheet = $1, version = version + 1, updated_at = now() WHERE id = $2`,
      [JSON.stringify(sheet), row.id]);

  if (want.splash !== undefined || want.hurt !== undefined) {
    const normal = want.splash === undefined ? null : (want.splash === "" ? "" : bytesFor.splash);
    const hurt   = want.hurt   === undefined ? null : (want.hurt   === "" ? "" : bytesFor.hurt);
    await db.query(
      `INSERT INTO character_art (character_id, normal, hurt, updated_at)
            VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), now())
       ON CONFLICT (character_id) DO UPDATE
              SET normal = COALESCE($2, character_art.normal),
                  hurt   = COALESCE($3, character_art.hurt),
                  updated_at = now()`,
      [row.id, normal, hurt]);
  }

  await logEvent(row.id, req.user.id, "pictures.set",
    { before, after: Object.fromEntries(Object.entries(want)) }, req.body?.note);

  const { rows: art } = await db.query(
    "SELECT normal <> '' AS has_normal, hurt <> '' AS has_hurt FROM character_art WHERE character_id = $1",
    [row.id]);
  res.json({ pictures: {
    portrait: sheet.portrait || "", fullArt: sheet.fullArt || "",
    splash: !!art[0]?.has_normal, hurt: !!art[0]?.has_hurt,
  } });
});

// ── Lineups kept for later ──────────────────────────────────
// The NPC side only. The party is whoever is at the table that night, and a saved fight that
// remembered last month's hit points would be a lie the DM has to spot.
app.get("/api/initiative/encounters/:id", requireUser, requireDm, async (req, res) => {
  const { rows } = await db.query("SELECT * FROM init_encounters WHERE id = $1",
    [iNum(req.params.id, 1, 10 ** 9, 0)]);
  if (!rows[0]) return res.status(404).json({ error: "No such encounter." });
  let data = {}; try { data = JSON.parse(rows[0].data || "{}"); } catch { data = {}; }
  res.json({ name: rows[0].name, combatants: (Array.isArray(data.combatants) ? data.combatants : [])
    .slice(0, INIT_MAX).map(cleanCombatant).filter(c => c.kind === "npc") });
});

app.post("/api/initiative/encounters", requireUser, requireDm, INIT_JSON, async (req, res) => {
  const name = iStr(req.body?.name, 80);
  if (!name) return res.status(400).json({ error: "An encounter wants a name." });
  const combatants = (Array.isArray(req.body?.combatants) ? req.body.combatants : [])
    .slice(0, INIT_MAX).map(cleanCombatant).filter(c => c.kind === "npc");
  if (!combatants.length) return res.status(400).json({ error: "Nothing to save." });
  const { rows } = await db.query(
    `INSERT INTO init_encounters (name, data, updated_at) VALUES ($1,$2,now())
       ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()
     RETURNING id, name, updated_at`, [name, JSON.stringify({ combatants })]);
  res.json({ encounter: { id: rows[0].id, name: rows[0].name, updatedAt: rows[0].updated_at } });
});

app.delete("/api/initiative/encounters/:id", requireUser, requireDm, async (req, res) => {
  await db.query("DELETE FROM init_encounters WHERE id = $1", [iNum(req.params.id, 1, 10 ** 9, 0)]);
  res.json({ ok: true });
});

// ── The Enemy Library ───────────────────────────────────────
// One creature per row, kept to be used again. A lineup above is a whole fight as the board held it;
// this is the Glassling itself, and the DM drops four of them into any fight from the add drawer.
//
// It is NOT served with GET /api/initiative, which the board polls every four seconds. Sixty-three
// creatures with a portrait each is a megabyte, and a megabyte down the wire fifteen times a minute
// for a list that changes once a month is how you make a board that stutters mid-fight. The page
// fetches it once when it opens and again after it has changed something, which is the whole of it.
const LIB_MAX = 400;

const libRow = r => {
  let data = {}; try { data = JSON.parse(r.data || "{}"); } catch { data = {}; }
  return { id: r.id, name: r.name, tag: r.tag || "", cr: r.cr || "",
           // Whether it HAS splash art, never the art itself — the editor only needs to know which
           // of the two boxes to draw filled, and the room fetches the bytes by id when it needs one.
           art: { normal: !!r.has_normal, hurt: !!r.has_hurt },
           mon: cleanCombatant({ ...(data.mon || {}), kind: "npc", name: r.name }) };
};
const LIB_SELECT = `SELECT l.id, l.name, l.tag, l.cr, l.data,
                           a.normal <> '' AS has_normal, a.hurt <> '' AS has_hurt
                      FROM init_library l
                 LEFT JOIN init_library_art a ON a.entry_id = l.id`;

app.get("/api/initiative/library", requireUser, requireDm, async (req, res) => {
  const { rows } = await db.query(`${LIB_SELECT} ORDER BY lower(l.name)`);
  res.json({ library: rows.map(libRow), seed: await seedSize() });
});

// Create or overwrite. With an `id` this is an edit, and the name may change with it; without one it
// is an upsert by name, which is what "save this monster to the library" off a board row means.
app.post("/api/initiative/library", requireUser, requireDm, INIT_JSON, async (req, res) => {
  const name = iStr(req.body?.name, 60);
  if (!name) return res.status(400).json({ error: "A library entry wants a name." });
  const tag = iStr(req.body?.tag, 40);
  const cr = iStr(req.body?.cr, 12);
  // Stored at FULL hit points with nothing on it: a library entry is the creature as it walks in,
  // never as it was left — conditions, counters spent and a rolled initiative all belong to the
  // fight it was in, not to the thing itself.
  const mon = cleanCombatant({ ...req.body?.mon, kind: "npc", name });
  const fresh = { ...mon, hp: mon.hpMax, tempHp: 0, init: null, conditions: [], down: false,
                  hidden: false, note: iStr(req.body?.mon?.note, 400),
                  // A whole turn in hand: what it had spent belongs to the fight it was in.
                  turn: { action: 0, bonus: 0, move: 0, reaction: 0 } };
  if (fresh.boss) { fresh.boss.legendary = fresh.boss.legendaryMax; fresh.boss.phase = 1; fresh.boss.inits = []; }
  if (fresh.nightmare) fresh.nightmare.roots = fresh.nightmare.rootsMax;
  // Argued-down Renown and paid Subtractions belong to the fight it was in, not to the creature.
  if (fresh.reverian) { fresh.reverian.renown = fresh.reverian.renownMax; fresh.reverian.subtracted = []; }
  if (fresh.grimm) fresh.grimm.left = fresh.grimm.total;        // rested, like everything else here
  for (const k of fresh.counters) if (k.max != null) k.n = k.max;

  const id = iNum(req.body?.id, 1, 10 ** 9, 0);
  const payload = JSON.stringify({ mon: fresh });
  // Read back through LIB_SELECT rather than trusting the RETURNING row: the art flags come from a
  // join, and an entry saved without them would tell the editor its paintings had gone.
  const libOne = async entryId => {
    const { rows } = await db.query(`${LIB_SELECT} WHERE l.id = $1`, [entryId]);
    return rows[0] ? libRow(rows[0]) : null;
  };

  if (id) {
    const { rows } = await db.query(
      `UPDATE init_library SET name = $2, tag = $3, cr = $4, data = $5, updated_at = now()
         WHERE id = $1 RETURNING id`, [id, name, tag, cr, payload]);
    if (!rows[0]) return res.status(404).json({ error: "No such library entry." });
    return res.json({ entry: await libOne(id) });
  }
  const { rows: count } = await db.query("SELECT count(*)::int AS n FROM init_library");
  if (count[0].n >= LIB_MAX) return res.status(400).json({ error: "The library is full." });
  const { rows } = await db.query(
    `INSERT INTO init_library (name, tag, cr, data, updated_at) VALUES ($1,$2,$3,$4,now())
       ON CONFLICT (name) DO UPDATE
              SET tag = EXCLUDED.tag, cr = EXCLUDED.cr, data = EXCLUDED.data, updated_at = now()
     RETURNING id`, [name, tag, cr, payload]);
  res.json({ entry: await libOne(rows[0].id) });
});

app.delete("/api/initiative/library/:id", requireUser, requireDm, async (req, res) => {
  // Its art goes with it — init_library_art cascades on this delete.
  await db.query("DELETE FROM init_library WHERE id = $1", [iNum(req.params.id, 1, 10 ** 9, 0)]);
  res.json({ ok: true });
});

// ── A library creature's splash art ─────────────────────────
// The same arrangement as a character's, for the same reason: whole pictures served as BYTES from a
// route of its own, so the room asks for one image per turn and the browser caches it, instead of
// them riding inside a board that crosses to the television every four seconds.
//
// Against the ENTRY, so it is uploaded once and all four Glasslings in tonight's fight have it.
app.put("/api/initiative/library/:id/art", requireUser, requireDm, INIT_JSON, async (req, res) => {
  const id = iNum(req.params.id, 1, 10 ** 9, 0);
  const { rows } = await db.query("SELECT id FROM init_library WHERE id = $1", [id]);
  if (!rows[0]) return res.status(404).json({ error: "No such library entry." });

  const read = key => {
    const v = req.body?.[key];
    if (v === null || v === "") return "";                 // cleared on purpose
    if (v === undefined) return undefined;                 // left alone
    const s = String(v);
    if (s.length > ART_MAX || !ART_OK.test(s)) return null; // refused
    return s;
  };
  const normal = read("normal"), hurt = read("hurt");
  if (normal === null || hurt === null)
    return res.status(400).json({ error: "That has to be a PNG, JPEG or WebP under 900kb." });
  if (normal === undefined && hurt === undefined)
    return res.status(400).json({ error: "Nothing to set." });

  await db.query(
    // The empty strings matter: a first upload sets ONE of the two, and the column it does not set
    // is NOT NULL — so the insert writes "" there and the update leaves whatever is already in it.
    `INSERT INTO init_library_art (entry_id, normal, hurt, updated_at)
          VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), now())
     ON CONFLICT (entry_id) DO UPDATE
            SET normal = COALESCE($2, init_library_art.normal),
                hurt   = COALESCE($3, init_library_art.hurt),
                updated_at = now()`,
    [id, normal === undefined ? null : normal, hurt === undefined ? null : hurt]);
  const { rows: got } = await db.query(
    "SELECT normal <> '' AS has_normal, hurt <> '' AS has_hurt FROM init_library_art WHERE entry_id = $1", [id]);
  res.json({ art: { normal: !!got[0]?.has_normal, hurt: !!got[0]?.has_hurt } });
});

// Anybody signed in may fetch it: it is on the television in the room, and the room is the point.
app.get("/api/initiative/library/:id/art/:kind", requireUser, async (req, res) => {
  const id = iNum(req.params.id, 1, 10 ** 9, 0);
  const kind = req.params.kind === "hurt" ? "hurt" : "normal";
  const { rows } = await db.query(
    `SELECT ${kind} AS art, updated_at FROM init_library_art WHERE entry_id = $1`, [id]);
  const m = ART_OK.exec(rows[0]?.art || "");
  if (!m) return res.status(404).end();
  const tag = `"lib${id}-${kind}-${new Date(rows[0].updated_at).getTime()}"`;
  if (req.headers["if-none-match"] === tag) return res.status(304).end();
  res.set("Content-Type", `image/${m[1]}`);
  res.set("Cache-Control", "private, max-age=0, must-revalidate");
  res.set("ETag", tag);
  res.end(Buffer.from(m[2], "base64"));
});

// Which library creatures behind the monsters on this board have art. One small query of flags
// rather than the pictures: the room is handed ids and asks for the one image it needs.
async function libArtFor(state) {
  const ids = [...new Set(state.combatants
    .filter(c => c.kind === "npc" && c.libId).map(c => c.libId))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    `SELECT entry_id, normal <> '' AS has_normal, hurt <> '' AS has_hurt
       FROM init_library_art WHERE entry_id = ANY($1::int[])`, [ids]);
  return new Map(rows.map(r => [Number(r.entry_id), { normal: !!r.has_normal, hurt: !!r.has_hurt }]));
}

// ── Importing from the vault ────────────────────────────────
// `stat blocks/*.md` is on the DM's own drive and never reaches this server, so the parsing happened
// on his machine: tools/build-bestiary.mjs reads the folder and writes server/bestiary.json, which
// is what ships. Re-running it after writing a new stat block and redeploying puts that creature
// here, and pressing Import brings it in.
//
// Import only ADDS. A name already in the library is left exactly as it is, because by then it is
// whatever the DM edited it into — and the whole point of an editable library is that his number
// wins over the one a regex read out of a markdown file.
let BESTIARY = null;
async function bestiary() {
  if (BESTIARY) return BESTIARY;
  try {
    const raw = JSON.parse(await readFile(path.join(ROOT, "server", "bestiary.json"), "utf8"));
    BESTIARY = { builtAt: String(raw.builtAt || ""), entries: (raw.entries || []).slice(0, LIB_MAX) };
  } catch { BESTIARY = { builtAt: "", entries: [] }; }
  return BESTIARY;
}
const seedSize = async () => { const b = await bestiary(); return { count: b.entries.length, builtAt: b.builtAt }; };

async function importBestiary() {
  const b = await bestiary();
  let added = 0;
  for (const e of b.entries) {
    const name = iStr(e?.name, 60);
    if (!name) continue;
    const mon = cleanCombatant({ ...e.mon, kind: "npc", name });
    // RETURNING rather than rowCount: the embedded database the server falls back to locally does
    // not report one, so counting on it gave a NaN that read as "nothing was imported".
    const { rows } = await db.query(
      `INSERT INTO init_library (name, tag, cr, data, updated_at) VALUES ($1,$2,$3,$4,now())
         ON CONFLICT (name) DO NOTHING
       RETURNING id`,
      [name, iStr(e?.tag, 40), iStr(e?.cr, 12), JSON.stringify({ mon })]);
    added += rows.length;
  }
  return { added, already: b.entries.length - added };
}

app.post("/api/initiative/library/import", requireUser, requireDm, async (req, res) => {
  const got = await importBestiary();
  const { rows } = await db.query(`${LIB_SELECT} ORDER BY lower(l.name)`);
  res.json({ ...got, library: rows.map(libRow) });
});

// ══ THE CONDITION LIBRARY ═══════════════════════════════════
// The Enemy Library's twin, and built the same way: one state per row, editable, seeded once from
// the campaign's own catalogue. The picker that used to live here was eighteen hard-coded names
// with no duration and nothing about what any of them DID — which meant the board could say a
// monster was Restrained and could not say that its Dexterity saves were at disadvantage.
//
// Its own route rather than part of the board's payload: the board is polled every four seconds and
// eighty-five conditions with their rules text is forty kilobytes that has not changed since the
// page opened.
const CONDS_MAX = 400;

const condRow = r => {
  let d = {}; try { d = JSON.parse(r.data || "{}"); } catch { d = {}; }
  return {
    id: r.id, name: r.name, kind: r.kind || "custom",
    text: iStr(d.text, 900), dur: iStr(d.dur, 60),
    rounds: d.rounds == null ? null : iNum(d.rounds, 1, 99, 1),
    effects: cleanCondEffects(d.effects),
    tick: cleanCondTick(d.tick), save: cleanCondSave(d.save),
  };
};
const CONDS_SELECT = "SELECT id, name, kind, data FROM init_conditions";

app.get("/api/initiative/conditions", requireUser, requireDm, async (req, res) => {
  const { rows } = await db.query(`${CONDS_SELECT} ORDER BY lower(name)`);
  res.json({ conditions: rows.map(condRow), seed: conditionBook.seedConditions().length });
});

// Create, or overwrite with an `id`. A DM editing 5e's Prone is editing it for good and on purpose
// — the `kind` is kept so the list can still say where it came from, but nothing here defends the
// catalogue's version of a rule against the DM's. That is what an editable library is for.
app.post("/api/initiative/conditions", requireUser, requireDm, async (req, res) => {
  const name = iStr(req.body?.name, 40);
  if (!name) return res.status(400).json({ error: "A condition wants a name." });
  const id = iNum(req.body?.id, 1, 10 ** 9, 0);
  const kind = ["std", "named", "custom"].includes(req.body?.kind) ? req.body.kind : "custom";
  const payload = JSON.stringify({
    text: iStr(req.body?.text, 900),
    dur: iStr(req.body?.dur, 60),
    rounds: req.body?.rounds == null || req.body?.rounds === "" ? null : iNum(req.body.rounds, 1, 99, 1),
    effects: cleanCondEffects(req.body?.effects),
    tick: req.body?.tick ? cleanCondTick(req.body.tick) : null,
    save: req.body?.save ? cleanCondSave(req.body.save) : null,
  });

  const one = async rowId => {
    const { rows } = await db.query(`${CONDS_SELECT} WHERE id = $1`, [rowId]);
    return rows[0] ? condRow(rows[0]) : null;
  };
  if (id) {
    const { rows } = await db.query(
      `UPDATE init_conditions SET name = $2, kind = $3, data = $4, updated_at = now()
         WHERE id = $1 RETURNING id`, [id, name, kind, payload]);
    if (!rows[0]) return res.status(404).json({ error: "No such condition." });
    return res.json({ entry: await one(id) });
  }
  const { rows: count } = await db.query("SELECT count(*)::int AS n FROM init_conditions");
  if (count[0].n >= CONDS_MAX) return res.status(400).json({ error: "The condition library is full." });
  const { rows } = await db.query(
    `INSERT INTO init_conditions (name, kind, data, updated_at) VALUES ($1,$2,$3,now())
       ON CONFLICT (name) DO UPDATE SET kind = EXCLUDED.kind, data = EXCLUDED.data, updated_at = now()
     RETURNING id`, [name, kind, payload]);
  res.json({ entry: await one(rows[0].id) });
});

app.delete("/api/initiative/conditions/:id", requireUser, requireDm, async (req, res) => {
  await db.query("DELETE FROM init_conditions WHERE id = $1", [iNum(req.params.id, 1, 10 ** 9, 0)]);
  res.json({ ok: true });
});

// Put back whatever is missing from the campaign's own catalogue. Only ADDS, exactly like the
// bestiary's Import: a condition the DM has edited is whatever he edited it into, and his wording
// wins over `sheet/js/conditions.js` every time.
async function importConditions() {
  let added = 0;
  for (const c of conditionBook.seedConditions()) {
    const { rows } = await db.query(
      `INSERT INTO init_conditions (name, kind, data, updated_at) VALUES ($1,$2,$3,now())
         ON CONFLICT (name) DO NOTHING RETURNING id`,
      [iStr(c.name, 40), c.kind, JSON.stringify({
        text: iStr(c.text, 900), dur: iStr(c.dur, 60), rounds: c.rounds,
        effects: cleanCondEffects(c.effects), tick: c.tick, save: c.save })]);
    added += rows.length;
  }
  return added;
}

app.post("/api/initiative/conditions/import", requireUser, requireDm, async (req, res) => {
  const added = await importConditions();
  const { rows } = await db.query(`${CONDS_SELECT} ORDER BY lower(name)`);
  res.json({ added, conditions: rows.map(condRow) });
});

// ── A condition landing on a PLAYER ─────────────────────────
// A monster's conditions are the board's own; a player's are their SHEET's, and their sheet has an
// engine. So a condition with teeth applied to a PC becomes real `character_effects` rows — the
// same rail another player's seal grants down — and their own AC, saves and attack rolls move on
// their own screen, with the condition's name in the breakdown. A word on the DM's board that the
// player has to remember to apply is the same as no condition at all.
//
// WHAT CANNOT LAND. Only what the engine can read: a flat modifier, advantage, disadvantage. The
// tick damage and the save to shake it off are the DM's to call — there is nothing on a sheet that
// rolls a creature's own recurring damage, and inventing one here would be inventing a rule.
//
// The group is DERIVED from the character and the name rather than stored, so lifting the condition
// a week later finds its rows without the board having had to remember a number.
const condGroup = (charId, name) =>
  `cond:${charId}:${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30)}`;

app.post("/api/initiative/conditions/apply", requireUser, requireDm, async (req, res) => {
  const charId = iNum(req.body?.charId, 1, 10 ** 9, 0);
  const name = iStr(req.body?.cond?.name, 40);
  if (!charId || !name) return res.status(400).json({ error: "Which condition, on whom?" });
  const { rows: who } = await db.query("SELECT id, name FROM characters WHERE id = $1", [charId]);
  if (!who[0]) return res.status(404).json({ error: "No such character." });

  const effects = cleanCondEffects(req.body?.cond?.effects)
    .filter(e => e.kind !== "modifier" || e.amount);
  const rounds = req.body?.cond?.rounds == null ? null : iNum(req.body.cond.rounds, 1, 99, 1);
  const group = condGroup(charId, name);

  // Applied twice is applied once — a condition does not stack with itself (the table's own rule),
  // and two Restraineds would be two disadvantages the player has to dismiss one at a time.
  await db.query(
    `UPDATE character_effects SET ended_at = now()
      WHERE concentration_group = $1 AND ended_at IS NULL`, [group]);

  const made = [];
  for (const e of effects) {
    const { rows } = await db.query(
      `INSERT INTO character_effects
         (character_id, from_character_id, from_user_id, label, formula, note,
          kind, payload, target, amount, rounds, concentration_group)
       VALUES ($1, NULL, $2, $3, '', '', $4, '{}', $5, $6, $7, $8) RETURNING id`,
      [charId, req.user.id, name, e.kind, e.target, e.kind === "modifier" ? e.amount : 0,
       rounds, group]);
    made.push(rows[0].id);
  }
  // On the recipient's own log, because it is their sheet that changed — and theirs is the question
  // asked six weeks later about where a −2 came from.
  if (made.length)
    await logEvent(charId, req.user.id, "condition.applied",
      { condition: name, rows: made.length, rounds, group });
  res.json({ granted: made.length });
});

app.post("/api/initiative/conditions/lift", requireUser, requireDm, async (req, res) => {
  const charId = iNum(req.body?.charId, 1, 10 ** 9, 0);
  const name = iStr(req.body?.name, 40);
  if (!charId || !name) return res.status(400).json({ error: "Which condition, on whom?" });
  const group = condGroup(charId, name);
  const { rows } = await db.query(
    `UPDATE character_effects SET ended_at = now()
      WHERE concentration_group = $1 AND ended_at IS NULL RETURNING id`, [group]);
  if (rows.length)
    await logEvent(charId, req.user.id, "condition.lifted", { condition: name, rows: rows.length, group });
  res.json({ ended: rows.length });
});

app.use("/api/admin", admin);
app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));

// ── The builder itself. Only these folders are public — cognitions/ and server/ never are.
app.use("/css", express.static(path.join(ROOT, "css")));
app.use("/js", express.static(path.join(ROOT, "js")));
// The front page (index.html) is where everyone signs in; the Grimm Companion has no sign-in of its
// own, so without a session it sends you back there.
app.use("/grimms", async (req, res, next) => {
  // The Grimm book is referenced by the Admin page too, which can be opened signed out. Let that
  // one asset through — the route below serves an empty book to anyone without a session, so it
  // parses as JavaScript instead of redirecting to a page of HTML.
  if (req.path === "/js/data.js") return next();
  return (await currentUser(req)) ? next() : res.redirect("/");
});

// The Grimm data carries every Reality Shift, so a player is served a copy with the ones the DM
// hasn't revealed cut out — hiding them in the page would leave the text a click away in the file.
const GRIMM_DATA_FILE = path.join(ROOT, "grimms", "js", "data.js");
const GRIMM_DATA = JSON.parse((await readFile(GRIMM_DATA_FILE, "utf8")).replace(/^[^{]*/, "").replace(/;\s*$/, ""));
const dataCache = new Map();
function grimmDataFor(shifts, shackles) {
  const key = "s:" + [...shifts].sort().join(",") + "|b:" + [...shackles].sort().join(",");
  if (!dataCache.has(key)) {
    const data = { ...GRIMM_DATA, grimms: GRIMM_DATA.grimms.map(g => {
      const out = { ...g };
      if (!shifts.has(g.id)) out.shift = null;
      if (!shackles.has(g.id)) {
        out.shackle = null;
        // The Divine and Forbidden Forms are the Shackle Break's payload, not a separate feature:
        // twelve stat blocks that spell out the mechanic in full, each headed "Divine Form — Exalted
        // Servant". Withholding the rules while serving the forms would reveal it anyway, so they go
        // with it. The Base stat block of each soul stays — that is what the player uses every session.
        out.servants = (g.servants || []).map(s => ({ ...s, divine: null, forbidden: null }));
        // Same reasoning for a troop the Break calls: The Fallen Hero's statblock IS the payload of
        // White Rabbit's Shackle Break, and his note says so in its first paragraph. Serving him
        // while withholding the Break would hand the player the secret and keep the rules.
        out.troops = (g.troops || []).filter(t => t.secret !== "shackle");
      }
      if (!shifts.has(g.id)) out.troops = (out.troops || g.troops || []).filter(t => t.secret !== "shift");
      return out;
    }) };
    if (dataCache.size > 32) dataCache.clear();
    dataCache.set(key, "window.GRIMM_DATA = " + JSON.stringify(data) + ";\n");
  }
  return dataCache.get(key);
}
app.get("/grimms/js/data.js", async (req, res) => {
  const user = await currentUser(req);
  // Signed out, the book itself is campaign material — serve nothing rather than a redirect
  if (!user) return res.type("application/javascript").set("Cache-Control", "no-store")
    .send('window.GRIMM_DATA = { "grimms": [] };\n');
  let shifts, shackles;
  if (user.role === "dm") {
    const all = new Set(GRIMM_DATA.grimms.map(g => g.id));
    shifts = all; shackles = all;
  } else {
    const { rows } = await db.query(
      "SELECT grimm_id, key FROM grimm_toggles WHERE key IN ('shift', 'shackle') AND enabled");
    shifts = new Set(rows.filter(r => r.key === "shift").map(r => r.grimm_id));
    shackles = new Set(rows.filter(r => r.key === "shackle").map(r => r.grimm_id));
  }
  res.type("application/javascript").set("Cache-Control", "no-store").send(grimmDataFor(shifts, shackles));
});

app.use("/grimms", express.static(path.join(ROOT, "grimms")));

// The World Map was DM-only while the pins were being set; it opened to the table on 2026-10-23
// (Juan). It still wants a session — the map is campaign material, not a public page — but the
// role check is gone, and what each account may READ is settled in mapLocationsFor rather than
// here. /map/locations.json is registered further up and has already answered by the time this
// runs, which is what keeps its refusal a JSON one.
app.use("/map", async (req, res, next) => {
  return (await currentUser(req)) ? next() : res.redirect("/");
});
app.use("/map", express.static(path.join(ROOT, "map")));

// The Library — the campaign's shared documents, published from the vault and shown in a frame.
// The page holds nothing but that frame, and the site at the far end is public anyway; the session
// is here for consistency with the rest of the app and so the tool strip can ask who you are.
app.use("/library", async (req, res, next) => {
  return (await currentUser(req)) ? next() : res.redirect("/");
});
app.use("/library", express.static(path.join(ROOT, "library")));

// The Character Sheet. A session is enough — what a player may READ is settled by the routes above,
// every one of which is owner-scoped, so the page itself carries nothing privileged. The folder's
// data/ holds only the openly licensed SRD catalogue; anything the DM imported lives in the database.
app.use("/sheet", async (req, res, next) => {
  return (await currentUser(req)) ? next() : res.redirect("/");
});
app.use("/sheet", express.static(path.join(ROOT, "sheet")));

// The initiative board. A session is enough to be handed the page, the same as /sheet and /map: the
// page itself holds no fight, and what it is served when it asks is decided by /api/initiative —
// the whole board for the DM, the running order and nothing else for everybody else. The player
// view is the point of the tool, so a player must be able to open this URL; the ambush that is not
// on it was never sent to them.
app.use("/initiative", async (req, res, next) => {
  return (await currentUser(req)) ? next() : res.redirect("/");
});
app.use("/initiative", express.static(path.join(ROOT, "initiative")));

// "/" and "/index.html" are the same front page — an old bookmark or a hand-typed URL used to
// get Express's bare "Cannot GET /index.html" instead of the hub.
app.get(["/", "/index.html"], (req, res) => res.sendFile(path.join(ROOT, "index.html")));
app.get("/arcanum.html", (req, res) => res.sendFile(path.join(ROOT, "arcanum.html")));

// The old single-page Admin, kept as a redirect. It was admin.html at the root for a year, so it
// is in bookmarks and in the vault's own notes; those should land on the section rather than on
// Express's bare "Cannot GET". A hash rides along, so a link at a particular player still works.
app.get("/admin.html", (req, res) => res.redirect(301, "/admin/"));

// Admin — the DM's own section, served the way /sheet and /map are: a session is enough to be
// handed the files, and the page turns a player away itself with something better worded than a
// redirect. The real boundary has not moved — every call this section makes is behind requireDm,
// and the folder holds no data, only the four sections' code.
app.use("/admin", async (req, res, next) => {
  return (await currentUser(req)) ? next() : res.redirect("/");
});
app.use("/admin", express.static(path.join(ROOT, "admin")));

app.use((err, req, res, next) => {
  if (!err.status || err.status >= 500) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? "Bad request." : "Server error." });
});

// The library arrives filled, once. Here rather than inside seed() at the top of the file because
// seed() runs on a top-level await before this module body has reached `BESTIARY` — reaching down
// to it from up there is a ReferenceError, not a forward reference.
//
// The meta flag is what stops the sixty-three coming BACK: a DM who deleted a creature on purpose
// is not told again next deploy that it should be there. Topping up afterwards is the Import button,
// which he presses when he means it.
if (!(await db.query("SELECT 1 FROM meta WHERE key = 'init_library_seeded'")).rows.length) {
  const { added } = await importBestiary();
  const { count } = await seedSize();
  // ⚠️ Only close the door if there was something behind it. A deploy where server/bestiary.json
  // did not ship would otherwise burn the one-shot seed on an empty file and leave the library
  // empty for good — the flag says it has been done, so it never runs again.
  if (count) {
    await db.query("INSERT INTO meta (key, value) VALUES ('init_library_seeded', '1')");
    console.log(`Enemy Library seeded with ${added} of ${count} creatures from server/bestiary.json.`);
  } else {
    console.warn("Enemy Library NOT seeded — server/bestiary.json is missing or empty. "
      + "Run `node tools/build-bestiary.mjs`, commit the file, and redeploy.");
  }
}

// And the conditions, the same way and for the same reason: the flag is what stops eighty-five
// states coming BACK after the DM has thinned them down to the ones this campaign actually uses.
// `sheet/js/conditions.js` ships with the code rather than being a file that might not deploy, so
// there is no empty-file case to guard here — if the import found nothing, the catalogue is broken
// and the warning says so instead of quietly closing the door.
if (!(await db.query("SELECT 1 FROM meta WHERE key = 'init_conditions_seeded'")).rows.length) {
  const added = await importConditions();
  if (added) {
    await db.query("INSERT INTO meta (key, value) VALUES ('init_conditions_seeded', '1')");
    console.log(`Condition Library seeded with ${added} states from sheet/js/conditions.js.`);
  } else {
    console.warn("Condition Library NOT seeded — sheet/js/conditions.js produced no states.");
  }
}

app.listen(PORT, () => console.log(`Arcanum Veritas listening on :${PORT} — ${process.env.DATABASE_URL ? "Postgres" : "embedded database (.data/)"}`));
