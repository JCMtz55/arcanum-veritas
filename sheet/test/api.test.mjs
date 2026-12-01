// The character sheet's API, against a real server and a throwaway database.
//
// This suite is here for one reason: every rule about who may change what is enforced on the server,
// and a hidden button is not a permission. So it tries the escalations directly — a player writing
// their own level, reading someone else's sheet, spending a Fate charge twice, claiming an unlock
// that is already spent — rather than trusting that the UI will not offer them.
//
// It starts its own server on a free port with PGLITE_DIR pointed at a temporary directory, so it
// never touches the campaign's own .data/ database. Run with:  node --test sheet/test/

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DM_PASSWORD = "dm-test-password";
const PLAYER_PASSWORD = "player-test-password";

let server, dataDir, base;
const cookies = {};          // one jar per signed-in name

const freePort = () => new Promise(res => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); });
});

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), "av-sheet-test-"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;

  server = spawn(process.execPath, [path.join(ROOT, "server", "server.js")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), PGLITE_DIR: dataDir,
           DM_USERNAME: "dm", DM_PASSWORD, DATABASE_URL: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server never started")), 60_000);
    let out = "";
    server.stdout.on("data", d => {
      out += d;
      if (out.includes("listening on")) { clearTimeout(timer); resolve(); }
    });
    server.stderr.on("data", d => { out += d; });
    server.on("exit", c => { clearTimeout(timer); reject(new Error(`server exited ${c}: ${out}`)); });
  });

  await signIn("dm", "dm", DM_PASSWORD);
  // The DM makes the two player accounts, which is the only way an account comes into being.
  await api("dm", "POST", "/api/admin/users", { username: "tester", displayName: "Tester", password: PLAYER_PASSWORD });
  await api("dm", "POST", "/api/admin/users", { username: "other", displayName: "Other", password: PLAYER_PASSWORD });
  await signIn("tester", "tester", PLAYER_PASSWORD);
  await signIn("other", "other", PLAYER_PASSWORD);
});

after(async () => {
  server?.kill();
  if (dataDir) await rm(dataDir, { recursive: true, force: true }).catch(() => {});
});

async function raw(who, method, url, body) {
  return fetch(base + url, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}),
               ...(cookies[who] ? { Cookie: cookies[who] } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
}
async function api(who, method, url, body) {
  const r = await raw(who, method, url, body);
  const data = await r.json().catch(() => ({}));
  return { status: r.status, ...data };
}
async function signIn(who, username, password) {
  const r = await raw(null, "POST", "/api/login", { username, password });
  assert.equal(r.status, 200, `${username} could not sign in`);
  cookies[who] = (r.headers.getSetCookie?.() || [r.headers.get("set-cookie")])
    .filter(Boolean).map(c => c.split(";")[0]).join("; ");
}
const makeCharacter = (who, name) => api(who, "POST", "/api/characters", { name });

// ── Creation and ownership ──────────────────────────────────────────────
test("a new character starts at the engine's blank sheet with Dream 10", async () => {
  const { status, character } = await makeCharacter("tester", "Test Subject");
  assert.equal(status, 200);
  assert.equal(character.name, "Test Subject");
  assert.equal(character.level, 1);
  assert.equal(character.dream, 10);            // DM-01, set by the server and nowhere else
  assert.equal(character.fate, 0);
  assert.deepEqual(character.honor, { order: 0, chaos: 0 });
  assert.deepEqual(character.unspent, { honor: 0, morality: 0 });
  assert.equal(character.sheet.abilities.dream, 10);

  const list = await api("tester", "GET", "/api/characters");
  assert.ok(list.characters.some(c => c.id === character.id));
});

test("a character is invisible to another player, and says so as a 404", async () => {
  const { character } = await makeCharacter("tester", "Private");
  const seen = await api("other", "GET", `/api/characters/${character.id}`);
  assert.equal(seen.status, 404);               // the same answer a nonexistent row gives

  // Another player's list never contains it either.
  const theirs = await api("other", "GET", "/api/characters");
  assert.ok(!theirs.characters.some(c => c.id === character.id));

  // Writing it is refused too, not merely hidden.
  const written = await api("other", "PUT", `/api/characters/${character.id}`,
    { sheet: { hp: 999 }, version: character.version });
  assert.equal(written.status, 404);

  // The DM may read it — DM-003 — but the player's own list is still only their own.
  const dmSees = await api("dm", "GET", `/api/characters/${character.id}`);
  assert.equal(dmSees.status, 200);
});

test("signing out is required: the sheet page and its API refuse a stranger", async () => {
  assert.equal((await api(null, "GET", "/api/characters")).status, 401);
  assert.equal((await api(null, "GET", "/api/characters/party")).status, 401);
  const page = await raw(null, "GET", "/sheet/");
  assert.equal(page.status, 302);               // redirected to the front page, not served
});

// ── The protected columns ───────────────────────────────────────────────
test("a player cannot write level, Dream or Fate through their own sheet save", async () => {
  const { character } = await makeCharacter("tester", "Climber");

  const forged = await api("tester", "PUT", `/api/characters/${character.id}`, {
    version: character.version,
    sheet: {
      hp: 40, maxHp: 40,
      // Everything below is the DM's. A forged payload must lose all of it.
      level: 20, dream: 30, fate: 99,
      honor: { order: 99, chaos: 99 }, morality: { good: 99, evil: 99 },
      unspent: { honor: 99, morality: 99 },
    },
  });
  assert.equal(forged.status, 200);
  assert.equal(forged.character.level, 1);
  assert.equal(forged.character.dream, 10);
  assert.equal(forged.character.fate, 0);
  assert.deepEqual(forged.character.honor, { order: 0, chaos: 0 });
  assert.deepEqual(forged.character.unspent, { honor: 0, morality: 0 });
  // The keys are not merely ignored on read — they are not stored.
  assert.equal(forged.character.sheet.level, undefined);
  assert.equal(forged.character.sheet.fate, undefined);
  // What the player genuinely owns did save.
  assert.equal(forged.character.sheet.hp, 40);

  // And the DM-only routes refuse them outright.
  assert.equal((await api("tester", "PUT", `/api/characters/${character.id}/level`, { level: 20 })).status, 403);
  assert.equal((await api("tester", "PUT", `/api/characters/${character.id}/dream`, { dream: 30 })).status, 403);
  assert.equal((await api("tester", "PUT", `/api/characters/${character.id}/fate`, { fate: 9 })).status, 403);
  assert.equal((await api("tester", "POST", `/api/characters/${character.id}/unlocks`, { kind: "feat" })).status, 403);
});

test("a stale save is refused and handed the newer sheet", async () => {
  const { character } = await makeCharacter("tester", "Two Tabs");

  const first = await api("tester", "PUT", `/api/characters/${character.id}`,
    { sheet: { hp: 10 }, version: character.version });
  assert.equal(first.status, 200);
  assert.equal(first.character.version, character.version + 1);

  // The second tab still believes the old version. It must not overwrite the first tab's save.
  const stale = await api("tester", "PUT", `/api/characters/${character.id}`,
    { sheet: { hp: 99 }, version: character.version });
  assert.equal(stale.status, 409);
  assert.equal(stale.character.sheet.hp, 10);   // the newer content comes back to merge onto
  assert.equal(stale.character.version, character.version + 1);
});

// ── Level, allocations and unlocks ──────────────────────────────────────
test("a DM-granted level issues one Honor and one Morality allocation and a level unlock", async () => {
  const { character } = await makeCharacter("tester", "Riser");

  const up = await api("dm", "PUT", `/api/characters/${character.id}/level`,
    { level: 2, note: "Chapter 3 milestone" });
  assert.equal(up.status, 200);
  assert.equal(up.character.level, 2);
  assert.deepEqual(up.allocations, { honor: 1, morality: 1, levels: 1 });
  assert.deepEqual(up.character.unspent, { honor: 1, morality: 1 });

  const unlocks = await api("tester", "GET", `/api/characters/${character.id}/unlocks`);
  assert.equal(unlocks.unlocks.filter(u => u.kind === "level" && !u.consumed_at).length, 1);

  // Two levels at once issue two of each, however the levels split across classes.
  const jump = await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 4 });
  assert.deepEqual(jump.allocations, { honor: 2, morality: 2, levels: 2 });
  assert.deepEqual(jump.character.unspent, { honor: 3, morality: 3 });

  // The player spends one into the sub-score of their choice; the counter goes down, not the score up
  // on its own.
  const spent = await api("tester", "POST", `/api/characters/${character.id}/allocate`, { axis: "chaos" });
  assert.equal(spent.character.honor.chaos, 1);
  assert.equal(spent.character.unspent.honor, 2);

  // "Law" is the other name the rules note uses for Order, and it must land on the same column.
  const law = await api("tester", "POST", `/api/characters/${character.id}/allocate`, { axis: "law" });
  assert.equal(law.character.honor.order, 1);

  // A rollback issues nothing, and never hands back an allocation already spent.
  const down = await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 3 });
  assert.deepEqual(down.allocations, { honor: 0, morality: 0, levels: 0 });
  assert.equal(down.character.level, 3);
});

test("allocations cannot be spent past the number granted", async () => {
  const { character } = await makeCharacter("tester", "Greedy");
  await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 2 });

  assert.equal((await api("tester", "POST", `/api/characters/${character.id}/allocate`, { axis: "good" })).status, 200);
  const second = await api("tester", "POST", `/api/characters/${character.id}/allocate`, { axis: "good" });
  assert.equal(second.status, 400);
  assert.match(second.error, /no allocation left/i);

  assert.equal((await api("tester", "POST", `/api/characters/${character.id}/allocate`, { axis: "nonsense" })).status, 400);
});

test("an unlock is single-use", async () => {
  const { character } = await makeCharacter("tester", "Feated");
  const granted = await api("dm", "POST", `/api/characters/${character.id}/unlocks`,
    { kind: "feat", note: "Chapter reward" });
  assert.equal(granted.unlock.kind, "feat");

  const first = await api("tester", "POST", `/api/characters/${character.id}/unlocks/${granted.unlock.id}/consume`,
    { choice: { feat: "Alert" } });
  assert.equal(first.status, 200);
  assert.deepEqual(first.unlock.choice, { feat: "Alert" });

  const again = await api("tester", "POST", `/api/characters/${character.id}/unlocks/${granted.unlock.id}/consume`,
    { choice: { feat: "Actor" } });
  assert.equal(again.status, 400);
  assert.match(again.error, /already spent/i);

  // Another player cannot spend it either.
  const theft = await api("other", "POST", `/api/characters/${character.id}/unlocks/${granted.unlock.id}/consume`, {});
  assert.equal(theft.status, 404);

  assert.equal((await api("dm", "POST", `/api/characters/${character.id}/unlocks`, { kind: "wish" })).status, 400);
});

// ── Allowing a level, and the player taking it ──────────────────────────
// The LEVEL UP gate. Allowing does not move the level; spending the token does, server-side, in the
// statement that spends it — so the authority stays the DM's (DM-009) while the moment the features
// arrive is the player's (CS-063).
test("allowing a level opens it without taking it, and the player's press is what raises it", async () => {
  const { character } = await makeCharacter("tester", "Patient");

  const allowed = await api("dm", "POST", `/api/characters/${character.id}/level/allow`,
    { note: "Session 77 milestone" });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.targetLevel, 2);
  assert.equal(allowed.character.level, 1, "allowing a level must not take it");

  // The player sees exactly one open level token, and it names the level it is permission for.
  const open = (await api("tester", "GET", `/api/characters/${character.id}/unlocks`))
    .unlocks.filter(u => u.kind === "level" && !u.consumed_at);
  assert.equal(open.length, 1);
  assert.equal(open[0].target_level, 2);

  // A second one is refused: two buttons for one level would be two levels.
  const twice = await api("dm", "POST", `/api/characters/${character.id}/level/allow`);
  assert.equal(twice.status, 400);
  assert.match(twice.error, /already waiting/i);

  // Taking it raises the level and issues the allocations, in one answer.
  const took = await api("tester", "POST", `/api/characters/${character.id}/unlocks/${open[0].id}/consume`,
    { choice: { level: 2, className: "Fighter" } });
  assert.equal(took.status, 200);
  assert.equal(took.character.level, 2);
  assert.deepEqual(took.allocations, { honor: 1, morality: 1, levels: 1 });
  assert.deepEqual(took.character.unspent, { honor: 1, morality: 1 });
  assert.deepEqual(took.unlock.choice, { level: 2, className: "Fighter" });

  // And it cannot be taken again — one token, one level, whatever a retry or a double tap does.
  const again = await api("tester", "POST", `/api/characters/${character.id}/unlocks/${open[0].id}/consume`, {});
  assert.equal(again.status, 400);
  assert.equal((await api("tester", "GET", `/api/characters/${character.id}`)).character.level, 2);
});

test("only a DM may allow a level, and level 20 is the last one", async () => {
  const { character } = await makeCharacter("tester", "Capped");
  assert.equal((await api("tester", "POST", `/api/characters/${character.id}/level/allow`)).status, 403);
  assert.equal((await api("other", "POST", `/api/characters/${character.id}/level/allow`)).status, 403);

  await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 20 });
  const at20 = await api("dm", "POST", `/api/characters/${character.id}/level/allow`);
  assert.equal(at20.status, 400);
  assert.match(at20.error, /last one/i);
});

test("a token for a level the character already has adds its features and moves nothing", async () => {
  const { character } = await makeCharacter("tester", "Corrected");
  // The DM sets the level by hand — the correction path. It still issues a token per level gained, so
  // the player is walked through what those levels brought.
  await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 3 });
  const open = (await api("tester", "GET", `/api/characters/${character.id}/unlocks`))
    .unlocks.filter(u => u.kind === "level" && !u.consumed_at).sort((a, b) => a.target_level - b.target_level);
  assert.deepEqual(open.map(u => u.target_level), [2, 3]);

  // The level is already 3, so spending either of them issues no second helping of allocations.
  const out = await api("tester", "POST", `/api/characters/${character.id}/unlocks/${open[0].id}/consume`, {});
  assert.equal(out.character.level, 3);
  assert.deepEqual(out.allocations, { honor: 0, morality: 0, levels: 0 });
  assert.deepEqual(out.character.unspent, { honor: 2, morality: 2 });   // the two the grant issued, no more
});

test("a rollback takes its unspent level tokens with it", async () => {
  const { character } = await makeCharacter("tester", "Reverted");
  await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 5 });
  await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 2 });

  const open = (await api("tester", "GET", `/api/characters/${character.id}/unlocks`))
    .unlocks.filter(u => u.kind === "level" && !u.consumed_at);
  assert.deepEqual(open.map(u => u.target_level).sort((a, b) => a - b), [2],
    "a token for a level the character no longer has on the way must not offer a LEVEL UP back to it");
});

test("the party board says a level is waiting, and what the classes are", async () => {
  const { character } = await makeCharacter("tester", "Boarded");
  await api("tester", "PUT", `/api/characters/${character.id}`, {
    version: character.version,
    sheet: { classes: [{ name: "Fighter", level: 1, subclass: "Champion" }] },
  });
  await api("dm", "POST", `/api/characters/${character.id}/level/allow`);

  const card = (await api("dm", "GET", "/api/characters/party")).party.find(c => c.id === character.id);
  assert.equal(card.level, 1);
  assert.equal(card.pendingLevel, 2);
  assert.ok(card.openUnlocks >= 1);
  assert.deepEqual(card.classes, [{ name: "Fighter", level: 1, subclass: "Champion" }]);
});

// ── Fate ────────────────────────────────────────────────────────────────
test("a Fate use is spent once, by the player, and never recharges", async () => {
  const { character } = await makeCharacter("tester", "Fated");

  // Nothing to spend until the DM grants it (DM-05).
  const broke = await api("tester", "POST", `/api/characters/${character.id}/fate/spend`,
    { useId: "use-00000001" });
  assert.equal(broke.status, 400);
  assert.match(broke.error, /no Fate/i);

  await api("dm", "PUT", `/api/characters/${character.id}/fate`, { fate: 2, note: "Session 77" });

  const spent = await api("tester", "POST", `/api/characters/${character.id}/fate/spend`, {
    useId: "use-00000002",
    emphasis: { pairs: [{ dice: [3, 17], tie: true }, { dice: [1, 20], tie: false }], pick: 20 },
    original: { event: "death save", roll: 4 },
  });
  assert.equal(spent.fate, 1);

  // The same use arriving twice — a retry, a double tap, a reload mid-request — costs one charge.
  const repeat = await api("tester", "POST", `/api/characters/${character.id}/fate/spend`,
    { useId: "use-00000002" });
  assert.equal(repeat.fate, 1);
  assert.equal(repeat.repeated, true);

  // A genuinely new use spends the second charge, and then there are none.
  assert.equal((await api("tester", "POST", `/api/characters/${character.id}/fate/spend`, { useId: "use-00000003" })).fate, 0);
  assert.equal((await api("tester", "POST", `/api/characters/${character.id}/fate/spend`, { useId: "use-00000004" })).status, 400);

  // A use with no id is refused rather than guessed at.
  assert.equal((await api("tester", "POST", `/api/characters/${character.id}/fate/spend`, {})).status, 400);

  // Both faces, the rerolled tie and the selected result are in the audit log, with the original.
  // The log is newest-first and three uses were spent here, so find the one being asserted about.
  const { events } = await api("tester", "GET", `/api/characters/${character.id}/events`);
  const fate = events.find(e => e.action === "fate.spent" && e.detail.useId === "use-00000002");
  assert.equal(fate.detail.emphasis.pick, 20);
  assert.equal(fate.detail.emphasis.pairs[0].tie, true);
  assert.equal(fate.detail.original.roll, 4);
  assert.equal(fate.actor, "Tester");
});

// ── The audit log ───────────────────────────────────────────────────────
test("a Dream change must name the campaign event that caused it", async () => {
  const { character } = await makeCharacter("tester", "Dreamer");

  // DM-02: Dream rises only through a special campaign event, recorded with the change.
  const nameless = await api("dm", "PUT", `/api/characters/${character.id}/dream`, { dream: 24 });
  assert.equal(nameless.status, 400);
  assert.match(nameless.error, /name the campaign event/i);
  assert.equal((await api("dm", "GET", `/api/characters/${character.id}`)).character.dream, 10);

  const named = await api("dm", "PUT", `/api/characters/${character.id}/dream`,
    { dream: 24, note: "The Sun's gift, Session 76" });
  assert.equal(named.character.dream, 24);

  // Re-sending the same value is not a change, so it needs no event.
  assert.equal((await api("dm", "PUT", `/api/characters/${character.id}/dream`, { dream: 24 })).status, 200);
});

test("sensitive changes record actor, action and before/after", async () => {
  const { character } = await makeCharacter("tester", "Audited");
  await api("dm", "PUT", `/api/characters/${character.id}/dream`, { dream: 24, note: "S76 reward, party-wide" });

  const { events } = await api("tester", "GET", `/api/characters/${character.id}/events`);
  const dream = events.find(e => e.action === "dream.set");
  assert.equal(dream.detail.from, 10);
  assert.equal(dream.detail.to, 24);
  assert.equal(dream.note, "S76 reward, party-wide");
  assert.equal(dream.actor, "Dungeon Master");

  assert.ok(events.some(e => e.action === "character.created"));
});

// ── The DM's party board ────────────────────────────────────────────────
test("the party board is DM-only and computes the DCs the Wounds push up", async () => {
  const { character } = await makeCharacter("tester", "Wounded");
  await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 5 });
  await api("dm", "PUT", `/api/characters/${character.id}/dream`, { dream: 24, note: "S76" });

  const fresh = await api("tester", "GET", `/api/characters/${character.id}`);
  await api("tester", "PUT", `/api/characters/${character.id}`, {
    version: fresh.character.version,
    sheet: {
      ...fresh.character.sheet,
      hp: 31, maxHp: 94, tempHp: 5, ac: 18, speed: 30,
      abilities: { ...fresh.character.sheet.abilities, dex: 16, cha: 18 },
      wounds: 2, injuries: [{ name: "Ruptured Artery", healed: false }, { name: "Old scar", healed: true }],
      exhaustion: 1, dreamExhaustion: 7,
      modifiers: [{ id: "x", target: "ac", amount: 2, reason: "Shield of Faith", rounds: 10 }],
    },
  });

  assert.equal((await api("tester", "GET", "/api/characters/party")).status, 403);

  const { party } = await api("dm", "GET", "/api/characters/party");
  const card = party.find(c => c.id === character.id);
  assert.equal(card.player, "Tester");
  assert.equal(card.level, 5);
  assert.equal(card.hp, 31);
  assert.equal(card.maxHp, 94);
  assert.equal(card.tempHp, 5);
  assert.equal(card.ac, 20);                     // 18 + the named modifier
  assert.equal(card.initiative, 3);
  assert.equal(card.dream, 24);
  // Two Wounds and ONE unhealed Injury — the healed one must not count.
  assert.equal(card.wounds, 2);
  assert.equal(card.injuries, 2);
  assert.equal(card.unhealedInjuries, 1);
  assert.equal(card.deathSaveDC, 13);
  assert.equal(card.concentrationFloor, 13);

  // MIGRATION, 2026-11-18: this sheet was saved with `dreamExhaustion: 7`, which the 0-6 ladder no
  // longer has. It must come back as 6 rather than as a level the rules cannot describe.
  assert.equal(card.dreamExhaustion, 6);
  assert.equal(card.dreamExhaustionName, "Cognitive Collapse");
  assert.equal(card.dreamPenalty, -6);
  // ...and because 6 includes Identity Drift, the Dream modifier is denied — so a Dream score of 24
  // contributes nothing, here or to the Verum DC. The SCORE is still reported.
  assert.equal(card.dreamMod, 0);
  assert.equal(card.saveDc, 15);                 // 8 + PB 3 + highest-of-six (+4 Cha) + Dream 0
  // Level 6 carries the Hollowing, so the board gets what it needs to run it.
  assert.equal(card.hollowing.dc, 22);
  assert.equal(card.hollowing.toHollow, 3);
  assert.equal(card.hollowing.fractures, 0);
  assert.equal(card.hollowing.bonus, -2);        // +4 highest, no Dream modifier, -6
  assert.equal(card.activeModifiers, 1);
});

// ── What the DM may set ON the sheet ────────────────────────────────────
// The board writes hit points, conditions, the Wounds and the rest into the player's own JSON,
// which is the one place the DM reaches into a document they do not own. These are the tests that
// keep it narrow: a whitelist, the engine's bounds, DM only, and an audit row for every change.
//
// An account may hold 24 characters and this suite makes a lot of them, so these four tests get an
// account of their own rather than spending "tester"'s remaining budget — the same reason the kind
// tests below share one pair.
let BOARD = null;
async function board() {
  if (!BOARD) BOARD = (async () => {
    await api("dm", "POST", "/api/admin/users",
      { username: "board", displayName: "Board", password: PLAYER_PASSWORD }).catch(() => {});
    await signIn("board", "board", PLAYER_PASSWORD);
  })();
  await BOARD;
}

async function sheetWith(name, extra) {
  await board();
  const { character } = await makeCharacter("board", name);
  const fresh = await api("board", "GET", `/api/characters/${character.id}`);
  await api("board", "PUT", `/api/characters/${character.id}`, {
    version: fresh.character.version,
    sheet: { ...fresh.character.sheet, ...extra },
  });
  return character.id;
}

test("the DM sets what the table adjudicates, and nothing else", async () => {
  const id = await sheetWith("Adjudicated", { hp: 40, maxHp: 40 });

  // A player cannot reach it at all, whosever sheet it is.
  assert.equal((await api("board", "PUT", `/api/characters/${id}/vitals`, { vitals: { hp: 1 } })).status, 403);
  assert.equal((await api("other", "PUT", `/api/characters/${id}/vitals`, { vitals: { hp: 1 } })).status, 403);

  await api("dm", "PUT", `/api/characters/${id}/vitals`, {
    vitals: { hp: 12, tempHp: 4, wounds: 2, exhaustion: 1, dreamExhaustion: 3,
              conditions: [{ id: "stunned" }, { name: "Prone" }],
              injuries: [{ name: "Broken rib" }],
              inspiration: [{ die: "d6", why: "held the line" }] },
    note: "the dragon's second breath",
  });

  const card = (await api("dm", "GET", "/api/characters/party")).party.find(c => c.id === id);
  assert.equal(card.hp, 12);
  assert.equal(card.tempHp, 4);
  assert.equal(card.wounds, 2);
  assert.equal(card.exhaustion, 1);
  assert.equal(card.dreamExhaustion, 3);
  assert.equal(card.unhealedInjuries, 1);
  assert.equal(card.inspiration.length, 1);
  assert.equal(card.inspiration[0].die, "d6");
  // A rewritten condition keeps the engine's own id; anything else is free text with a made-up one.
  assert.deepEqual(card.conditions.map(c => c.id), ["stunned", card.conditions[1].id]);
  assert.equal(card.conditions[0].name, "Stunned");
  assert.equal(card.conditions[1].name, "Prone");
  assert.ok(card.conditions[1].id.startsWith("x:"));
  // Two Wounds and one unhealed Injury: 10 + 2 + 1.
  assert.equal(card.deathSaveDC, 13);

  // Out of bounds, and off the whitelist. Both refused rather than clamped or ignored.
  assert.equal((await api("dm", "PUT", `/api/characters/${id}/vitals`, { vitals: { hp: 999 } })).status, 400);
  assert.equal((await api("dm", "PUT", `/api/characters/${id}/vitals`, { vitals: { exhaustion: 9 } })).status, 400);
  assert.equal((await api("dm", "PUT", `/api/characters/${id}/vitals`, { vitals: { abilities: { str: 20 } } })).status, 400);
  assert.equal((await api("dm", "PUT", `/api/characters/${id}/vitals`, { vitals: { level: 9 } })).status, 400);
  // And nothing it refused landed.
  const again = (await api("dm", "GET", "/api/characters/party")).party.find(c => c.id === id);
  assert.equal(again.hp, 12);
  assert.equal(again.exhaustion, 1);

  const { events } = await api("dm", "GET", `/api/characters/${id}/events`);
  const logged = events.find(e => e.action === "vitals.set");
  assert.equal(logged.actor, "Dungeon Master");
  assert.equal(logged.note, "the dragon's second breath");
  assert.equal(logged.detail.before.hp, 40);
  assert.equal(logged.detail.after.hp, 12);
});

test("the player's own sheet is told what the DM changed", async () => {
  const id = await sheetWith("Told", { hp: 30, maxHp: 30 });
  const before = (await api("board", "GET", `/api/characters/${id}`)).character.version;

  await api("dm", "PUT", `/api/characters/${id}/vitals`, { vitals: { hp: 7, wounds: 1 } });

  // The small read the open sheet polls: the eight keys, and a version that says it moved.
  const seen = await api("board", "GET", `/api/characters/${id}/vitals`);
  assert.equal(seen.vitals.hp, 7);
  assert.equal(seen.vitals.wounds, 1);
  assert.ok(seen.version > before);
  // Somebody else's sheet is still a 404, exactly as the full read is.
  assert.equal((await api("other", "GET", `/api/characters/${id}/vitals`)).status, 404);

  // A client that had the sheet open and saves the old hit points back is refused rather than
  // winning — the DM's write bumped the version, which is the whole point of bumping it.
  const stale = await api("board", "PUT", `/api/characters/${id}`, { version: before, sheet: { hp: 30 } });
  assert.equal(stale.status, 409);
});

test("Honor and Morality are the DM's to set outright", async () => {
  await board();
  const { character } = await makeCharacter("board", "Aligned");
  assert.equal((await api("board", "PUT", `/api/characters/${character.id}/axes`,
    { axes: { order: 9 } })).status, 403);

  const out = await api("dm", "PUT", `/api/characters/${character.id}/axes`, {
    axes: { order: 4, chaos: 6, good: 3, evil: 1, honorUnspent: 2, moralityUnspent: 0 },
    note: "the Lion's court",
  });
  assert.equal(out.character.honor.order, 4);
  assert.equal(out.character.morality.good, 3);
  assert.equal(out.character.unspent.honor, 2);

  const card = (await api("dm", "GET", "/api/characters/party")).party.find(c => c.id === character.id);
  assert.equal(card.honor.total, 10);
  assert.equal(card.honor.chaosMod, 2);            // Chaos 6 over Order 4
  assert.equal(card.honor.orderMod, -2);
  assert.equal(card.morality.total, 4);
  assert.equal(card.corruptionSave, 0);            // ((3-1) + (4-6)) / 2

  assert.equal((await api("dm", "PUT", `/api/characters/${character.id}/axes`, { axes: { order: 200 } })).status, 400);
  assert.equal((await api("dm", "PUT", `/api/characters/${character.id}/axes`, { axes: { luck: 3 } })).status, 400);
});

test("the DM can grant a benefit with no caster behind it, and end it", async () => {
  const id = await sheetWith("Blessed", { hp: 20, maxHp: 20, ac: 15 });

  assert.equal((await api("other", "POST", `/api/characters/${id}/effects`,
    { label: "Not theirs", benefits: [{ kind: "modifier", target: "ac", amount: 2 }] })).status, 403);

  const made = await api("dm", "POST", `/api/characters/${id}/effects`, {
    label: "The Lion's regard", note: "knelt at the throne",
    benefits: [{ kind: "modifier", target: "ac", amount: 2, rounds: 10 }],
  });
  assert.equal(made.granted, 1);

  // It reaches the recipient's own sheet like any cast — and the board counts it in the AC.
  const mine = (await api("board", "GET", `/api/characters/${id}/effects`)).effects;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].label, "The Lion's regard");
  assert.equal(mine[0].player, "");                // nobody cast it
  const card = (await api("dm", "GET", "/api/characters/party")).party.find(c => c.id === id);
  assert.equal(card.ac, 17);
  assert.equal(card.effects[0].fromDm, true);

  await api("dm", "DELETE", `/api/effects/${mine[0].id}`);
  assert.equal((await api("board", "GET", `/api/characters/${id}/effects`)).effects.length, 0);

  assert.equal((await api("dm", "POST", `/api/characters/${id}/effects`, { label: "" })).status, 400);
  assert.equal((await api("dm", "POST", `/api/characters/${id}/effects`,
    { label: "Nothing at all", benefits: [{ kind: "modifier", target: "ac", amount: 0 }] })).status, 400);
});

test("archiving hides a character without deleting it", async () => {
  const { character } = await makeCharacter("tester", "Retired");
  await api("tester", "POST", `/api/characters/${character.id}/archive`, { archived: true });

  const list = await api("tester", "GET", "/api/characters");
  assert.ok(!list.characters.some(c => c.id === character.id));
  // Still there, still readable by id — archived, not gone.
  assert.equal((await api("tester", "GET", `/api/characters/${character.id}`)).status, 200);

  await api("tester", "POST", `/api/characters/${character.id}/archive`, { archived: false });
  assert.ok((await api("tester", "GET", "/api/characters")).characters.some(c => c.id === character.id));
});

// ── the compendium ──────────────────────────────────────────────────────
test("only the DM can import, and a preview changes nothing", async () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<compendium version="5">
  <race><name>Azurian Demi-Elf</name><size>M</size><speed>30</speed>
    <ability>Dex +2, Cha +1</ability>
    <trait><name>Starlit</name><text>You see by starlight as if it were day.</text></trait></race>
  <feat><name>Dreamtouched</name><prerequisite>Dream 13</prerequisite>
    <text>Your Dream score counts as 1 higher for prerequisites.</text></feat>
  <monster><name>Should Be Ignored</name></monster>
</compendium>`;

  assert.equal((await api("tester", "POST", "/api/compendium/import", { xml })).status, 403);

  const preview = await api("dm", "POST", "/api/compendium/import", { xml, source: "Ephemer" });
  assert.equal(preview.preview, true);
  assert.equal(preview.counts.race, 1);
  assert.equal(preview.counts.feat, 1);
  assert.equal(preview.total, 2);                 // the monster is dropped, not counted
  assert.ok(preview.sample.some(s => s.includes("Azurian Demi-Elf")));

  // A preview saves nothing.
  assert.equal(((await api("tester", "GET", "/api/compendium")).entries || []).length, 0);

  const done = await api("dm", "POST", "/api/compendium/import", { xml, source: "Ephemer", commit: true });
  assert.equal(done.imported, 2);

  // Players read it, so the sheet can offer it.
  const { entries } = await api("tester", "GET", "/api/compendium");
  assert.equal(entries.length, 2);
  const race = entries.find(e => e.kind === "race");
  assert.equal(race.name, "Azurian Demi-Elf");
  assert.equal(race.source, "Ephemer");
  assert.equal(race.data.ability, "Dex +2, Cha +1");
  assert.equal(race.data.traits[0].name, "Starlit");
  assert.equal(race.data.speed, 30);

  // Re-importing the same file is an upsert, not a pile of duplicates.
  await api("dm", "POST", "/api/compendium/import", { xml, source: "Ephemer", commit: true });
  assert.equal((await api("tester", "GET", "/api/compendium")).entries.length, 2);

  assert.equal((await api("dm", "POST", "/api/compendium/import", { xml: "nope" })).status, 400);
  assert.equal((await api("dm", "POST", "/api/compendium/import",
    { xml: "<compendium></compendium>" })).status, 400);
});

// ── One player's seal on another player's character ─────────────────────
// This is the first thing in the app that lets a player change somebody else's numbers, so every
// edge of it is tried here rather than trusted to the dialog that offers it.
test("a seal's benefit lands on another player's character without touching their sheet", async () => {
  const mine = (await makeCharacter("tester", "Caster")).character;
  const theirs = (await makeCharacter("other", "Recipient")).character;

  const cast = await api("tester", "POST", "/api/effects", {
    fromCharacterId: mine.id, label: "Bless",
    targets: [theirs.id], benefits: [{ target: "ac", amount: 2, rounds: 10 }],
  });
  assert.equal(cast.status, 200);
  assert.equal(cast.granted, 1);

  // The recipient sees it on their own character...
  const on = await api("other", "GET", `/api/characters/${theirs.id}/effects`);
  assert.equal(on.effects.length, 1);
  assert.equal(on.effects[0].amount, 2);
  assert.equal(on.effects[0].label, "Bless");
  assert.equal(on.effects[0].player, "Caster");       // who cast it, by character

  // ...and their SHEET is untouched, which is the whole point: no version moved, so nothing they
  // were editing was lost and no save of theirs will come back a conflict.
  const after = await api("other", "GET", `/api/characters/${theirs.id}`);
  assert.equal(after.character.version, theirs.version);
  assert.deepEqual(after.character.sheet.modifiers, []);

  // The DM's board says so too, and names the seal and the caster rather than only counting —
  // "why is their AC 21" is the question it exists to answer.
  const board = await api("dm", "GET", "/api/characters/party");
  const card = board.party.find(p => p.id === theirs.id);
  assert.equal(card.granted, 1);
  assert.equal(card.grantedFrom, "Bless (Caster)");
  assert.equal(card.ac, 12);                          // and the number already has it in

  // The caster keeps the cast on their own side, as one thing, so concentration can end it.
  const out = await api("tester", "GET", `/api/characters/${mine.id}/effects/out`);
  assert.equal(out.out.length, 1);
  assert.equal(out.out[0].onWhom, "Recipient");
  assert.equal((await api("tester", "POST",
    `/api/effects/concentration/${out.out[0].group}/end`)).ended, 1);
  assert.equal((await api("other", "GET", `/api/characters/${theirs.id}/effects`)).effects.length, 0);
});

test("a derived benefit is worth the CASTER's number, and stays worth it", async () => {
  const mine = (await makeCharacter("tester", "Dreamer")).character;
  const theirs = (await makeCharacter("other", "Blessed")).character;
  // Dream moves only with the event that moved it (DM-02), note included.
  await api("dm", "PUT", `/api/characters/${mine.id}/dream`, { dream: 20, note: "a test" });  // +5

  const cast = await api("tester", "POST", "/api/effects", {
    fromCharacterId: mine.id, label: "Gate of Caelum", targets: [theirs.id],
    benefits: [{ target: "saveDc", from: "dream", times: 2 }],
  });
  assert.equal(cast.status, 200, JSON.stringify(cast));
  const [e] = (await api("other", "GET", `/api/characters/${theirs.id}/effects`)).effects;
  assert.equal(e.amount, 10);                          // twice the caster's +5
  assert.equal(e.formula, "twice your Dream modifier");

  // The caster's Dream falling does not reach back into what already landed.
  await api("dm", "PUT", `/api/characters/${mine.id}/dream`, { dream: 10, note: "and back" });
  assert.equal((await api("other", "GET", `/api/characters/${theirs.id}/effects`)).effects[0].amount, 10);
});

test("a cast can only come from your own character, and only reach a player's", async () => {
  const mine = (await makeCharacter("tester", "Mine")).character;
  const theirs = (await makeCharacter("other", "Theirs")).character;
  const dms = (await makeCharacter("dm", "A Monster")).character;
  const ok = { label: "X", benefits: [{ target: "ac", amount: 2 }] };

  // Casting FROM somebody else's character is refused outright.
  assert.equal((await api("tester", "POST", "/api/effects",
    { ...ok, fromCharacterId: theirs.id, targets: [mine.id] })).status, 403);

  // The DM's own characters are not on the roster and cannot be granted to — a player's seal does
  // not reach the NPCs from here.
  const roster = await api("tester", "GET", "/api/party/roster");
  assert.ok(roster.roster.some(r => r.id === theirs.id));
  assert.ok(!roster.roster.some(r => r.id === dms.id));
  assert.equal((await api("tester", "POST", "/api/effects",
    { ...ok, fromCharacterId: mine.id, targets: [dms.id] })).status, 400);

  // A target the engine has no row for never becomes one.
  assert.equal((await api("tester", "POST", "/api/effects",
    { fromCharacterId: mine.id, label: "X", targets: [theirs.id],
      benefits: [{ target: "morale", amount: 2 }] })).status, 400);
  // Nor does a forged amount.
  assert.equal((await api("tester", "POST", "/api/effects",
    { fromCharacterId: mine.id, label: "X", targets: [theirs.id],
      benefits: [{ target: "ac", amount: 40000 }] })).status, 400);   // past MOD_AMOUNT_MAX (32767)
});

test("either end can drop a granted effect, and nobody else can", async () => {
  const mine = (await makeCharacter("tester", "Giver")).character;
  const theirs = (await makeCharacter("other", "Taker")).character;
  const cast = async () => {
    await api("tester", "POST", "/api/effects", { fromCharacterId: mine.id, label: "Aid",
      targets: [theirs.id], benefits: [{ target: "maxHp", amount: 5 }] });
    return (await api("other", "GET", `/api/characters/${theirs.id}/effects`)).effects.at(-1);
  };

  // The recipient drops one that is on them.
  let e = await cast();
  assert.equal((await api("other", "DELETE", `/api/effects/${e.id}`)).status, 200);
  assert.equal((await api("other", "GET", `/api/characters/${theirs.id}/effects`)).effects.length, 0);

  // The caster takes one back.
  e = await cast();
  assert.equal((await api("tester", "DELETE", `/api/effects/${e.id}`)).status, 200);

  // A third player can do neither.
  e = await cast();
  await api("dm", "POST", "/api/admin/users",
    { username: "third", displayName: "Third", password: PLAYER_PASSWORD }).catch(() => {});
  await signIn("third", "third", PLAYER_PASSWORD);
  assert.equal((await api("third", "DELETE", `/api/effects/${e.id}`)).status, 403);
  assert.equal((await api("other", "GET", `/api/characters/${theirs.id}/effects`)).effects.length, 1);
});

// An account may hold 24 characters, and this suite makes a lot of them — so the kind tests share
// one pair rather than each minting its own and walking the whole file into that ceiling.
let KINDS = null;
async function kindsPair() {
  if (!KINDS) KINDS = {
    mine: (await makeCharacter("tester", "Giver2")).character,
    theirs: (await makeCharacter("other", "Taker2")).character,
  };
  return KINDS;
}

test("a seal can hand over healing, a resistance and an extra action, each as its own kind", async () => {
  const { mine, theirs } = await kindsPair();
  const cast = await api("tester", "POST", "/api/effects", {
    fromCharacterId: mine.id, label: "Mercy", targets: [theirs.id],
    benefits: [
      { kind: "heal", dice: "3d8" },
      { kind: "defence", dtype: "fire", standing: "resistant", rounds: 10 },
      { kind: "turn", turnKind: "bonus", n: 1, rounds: 3 },
      { kind: "advantage", target: "skill:perception", rounds: 10 },
    ],
  });
  assert.equal(cast.status, 200, JSON.stringify(cast));
  assert.equal(cast.granted, 4);

  const { effects } = await api("other", "GET", `/api/characters/${theirs.id}/effects`);
  const byKind = Object.fromEntries(effects.map(e => [e.kind, e]));
  assert.deepEqual(byKind.heal.payload, { dice: "3d8" });
  assert.deepEqual(byKind.defence.payload, { dtype: "fire", standing: "resistant" });
  assert.deepEqual(byKind.turn.payload, { turnKind: "bonus", n: 1 });
  // Advantage rides in the target column beside a modifier's, and carries no amount.
  assert.equal(byKind.advantage.target, "skill:perception");
  assert.equal(byKind.advantage.amount, 0);

  // The ongoing three reach the DM's board through the engine, like any other granted effect.
  const board = await api("dm", "GET", "/api/characters/party");
  const card = board.party.find(p => p.id === theirs.id);
  assert.equal(card.granted, 4);
});

test("a one-time grant is taken once, by its recipient, and never twice", async () => {
  const { mine, theirs } = await kindsPair();
  await api("tester", "POST", "/api/effects", {
    fromCharacterId: mine.id, label: "Mercy", targets: [theirs.id],
    benefits: [{ kind: "heal", dice: "2d4" }, { kind: "ac-bonus-that-is-not", target: "ac", amount: 2 }],
  });
  const open = (await api("other", "GET", `/api/characters/${theirs.id}/effects`)).effects;
  const heal = open.find(e => e.kind === "heal");
  const mod = open.find(e => e.kind === "modifier");

  // The caster cannot take it for them, and neither can anybody else.
  assert.equal((await api("tester", "POST", `/api/effects/${heal.id}/apply`)).status, 403);
  // An ongoing effect is not something you "take" — it is already on you.
  assert.equal((await api("other", "POST", `/api/effects/${mod.id}/apply`)).status, 400);

  assert.equal((await api("other", "POST", `/api/effects/${heal.id}/apply`, { note: "9 healed" })).status, 200);
  // Spent: it leaves the open list, and a second press changes nothing.
  const after = (await api("other", "GET", `/api/characters/${theirs.id}/effects`)).effects;
  assert.ok(!after.some(e => e.id === heal.id));
  assert.ok(after.some(e => e.id === mod.id));          // the ongoing one is untouched
  assert.equal((await api("other", "POST", `/api/effects/${heal.id}/apply`)).status, 400);
});

test("a benefit the engine has no row for never becomes a grant, whatever its kind", async () => {
  const { mine, theirs } = await kindsPair();
  const bad = b => api("tester", "POST", "/api/effects",
    { fromCharacterId: mine.id, label: "X", targets: [theirs.id], benefits: [b] });

  assert.equal((await bad({ kind: "heal", dice: "lots" })).status, 400);
  assert.equal((await bad({ kind: "defence", dtype: "sadness", standing: "resistant" })).status, 400);
  // A seal hands out benefits, so a vulnerability is refused even though it is a real standing.
  assert.equal((await bad({ kind: "defence", dtype: "fire", standing: "vulnerable" })).status, 400);
  assert.equal((await bad({ kind: "turn", turnKind: "interlude" })).status, 400);
  // Advantage is scoped by the modifier targets, so it cannot be pointed at something no roll asks.
  assert.equal((await bad({ kind: "advantage", target: "vibes" })).status, 400);
});

test("bad input is refused rather than coerced", async () => {
  assert.equal((await api("tester", "POST", "/api/characters", { name: "" })).status, 400);
  const { character } = await makeCharacter("tester", "Validated");
  assert.equal((await api("tester", "PUT", `/api/characters/${character.id}`, { sheet: "nope", version: 1 })).status, 400);
  assert.equal((await api("tester", "PUT", `/api/characters/${character.id}`, { sheet: {} })).status, 400);
  assert.equal((await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 21 })).status, 400);
  assert.equal((await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 0 })).status, 400);
  assert.equal((await api("dm", "PUT", `/api/characters/${character.id}/fate`, { fate: -1 })).status, 400);
  assert.equal((await api("tester", "GET", "/api/characters/999999")).status, 404);
});

// ── Which Grimm an account holds ────────────────────────────────────────
// The link between a player and their Grimm used to be the account name matched against the Grimm's
// `short` in grimms/js/data.js — a CHARACTER name hard-coded in a build script — so a rename took a
// player's Grimm away in silence, and two of the eight shorts are Salomon and Solomon. It is now
// users.grimm_id, assigned by the DM. Neither "tester" nor "other" spells a Grimm short, so any
// Grimm they are seen to hold here came from an assignment and not from the old fallback.
const idOf = async name =>
  (await api("dm", "GET", "/api/admin/users")).users.find(u => u.username === name).id;

test("an account holds no Grimm until the DM assigns one", async () => {
  assert.equal((await api("tester", "GET", "/api/me")).user.grimmId, null);
  assert.equal((await api("dm", "GET", "/api/admin/users")).users
    .find(u => u.username === "tester").grimmId, null);
});

test("the DM assigns a Grimm and the player's own /api/me carries it", async () => {
  const tester = await idOf("tester");
  const r = await api("dm", "PUT", `/api/admin/users/${tester}/grimm`, { grimm: "thanatos" });
  assert.equal(r.status, 200);
  assert.equal(r.movedFrom, null);                // nobody held it before
  assert.equal((await api("tester", "GET", "/api/me")).user.grimmId, "thanatos");
});

test("a Grimm has one holder: assigning a held one moves it, and says whose it was", async () => {
  const other = await idOf("other");
  const r = await api("dm", "PUT", `/api/admin/users/${other}/grimm`, { grimm: "thanatos" });
  assert.equal(r.status, 200);
  assert.equal(r.movedFrom, "Tester");            // the answer names the previous holder
  assert.equal((await api("tester", "GET", "/api/me")).user.grimmId, null);
  assert.equal((await api("dm", "GET", "/api/admin/users")).users
    .filter(u => u.grimmId === "thanatos").length, 1);
});

test("a Grimm can be taken away again", async () => {
  const other = await idOf("other");
  assert.equal((await api("dm", "PUT", `/api/admin/users/${other}/grimm`, { grimm: null })).status, 200);
  assert.equal((await api("other", "GET", "/api/me")).user.grimmId, null);
});

test("only a real Grimm can be assigned, and only by the DM", async () => {
  const tester = await idOf("tester");
  // A name no Grimm in the data answers to — including one shaped like a path
  assert.equal((await api("dm", "PUT", `/api/admin/users/${tester}/grimm`, { grimm: "not-a-grimm" })).status, 404);
  assert.equal((await api("dm", "PUT", `/api/admin/users/${tester}/grimm`, { grimm: "../../etc/passwd" })).status, 404);
  // A hidden button is not a permission: a player must not reach the route at all.
  assert.equal((await api("tester", "PUT", `/api/admin/users/${tester}/grimm`, { grimm: "thanatos" })).status, 403);
  assert.equal((await api("other", "PUT", `/api/admin/users/${tester}/grimm`, { grimm: "thanatos" })).status, 403);
  assert.equal((await api("tester", "GET", "/api/me")).user.grimmId, null);
});

// The seeded party is the fallback's whole reason to exist: "grizzly" spells White Rabbit's short,
// so that account reads White Rabbit with nothing assigned. The trap is what happens when the Grimm
// is then assigned to somebody else — before the guard, BOTH read White Rabbit.
test("the name-match fallback goes quiet for a Grimm someone else is assigned", async () => {
  const grizzly = (await api("dm", "GET", "/api/admin/users")).users.find(u => u.username === "grizzly");
  await api("dm", "PATCH", `/api/admin/users/${grizzly.id}`, { password: PLAYER_PASSWORD });
  await signIn("grizzly", "grizzly", PLAYER_PASSWORD);

  // Nothing assigned, but the account name still spells it
  let me = (await api("grizzly", "GET", "/api/me")).user;
  assert.equal(me.grimmId, "white-rabbit");
  assert.equal(me.grimmAssigned, false);        // and the sheet is told it is only a guess

  // Give it to somebody else and the guess must stop being made
  const tester = await idOf("tester");
  await api("dm", "PUT", `/api/admin/users/${tester}/grimm`, { grimm: "white-rabbit" });
  assert.equal((await api("grizzly", "GET", "/api/me")).user.grimmId, null);
  me = (await api("tester", "GET", "/api/me")).user;
  assert.equal(me.grimmId, "white-rabbit");
  assert.equal(me.grimmAssigned, true);

  // Free it again and the fallback comes back
  await api("dm", "PUT", `/api/admin/users/${tester}/grimm`, { grimm: null });
  assert.equal((await api("grizzly", "GET", "/api/me")).user.grimmId, "white-rabbit");
});

test("the DM's own account is refused a Grimm — every one of them is already theirs to read", async () => {
  const dm = (await api("dm", "GET", "/api/admin/users")).users.find(u => u.role === "dm");
  assert.equal((await api("dm", "PUT", `/api/admin/users/${dm.id}/grimm`, { grimm: "makoa" })).status, 400);
});

// ── The Grimm Slots, shared by the Companion and the character sheet ────────────────────────────
// They were a line in one browser's localStorage until 2026-11-17, which is why the sheet could show
// what the DM keeps but never what the player was holding. ⭐ What these are really for: the SERVER
// owns the arithmetic. The sheet asks for one slot and is told what is left, so it cannot hold a
// stale copy of a rule the Companion has changed.
const FULL = { stage: "awakened", used: 0, temp: 0, tempUsed: 0, familiar: false };

test("a Grimm holds no slots until something says so, and the Companion's mirror writes them", async () => {
  assert.equal(Object.keys((await api("tester", "GET", "/api/grimms/live")).grimms).length, 0);

  const put = await api("tester", "PUT", "/api/grimms/live/white-rabbit",
    { ...FULL, used: 2, temp: 1 });
  assert.equal(put.status, 200);
  assert.deepEqual(put.live,
    { stage: "awakened", used: 2, temp: 1, tempUsed: 0, familiar: false, base: 6, total: 7, left: 5 });

  const got = (await api("tester", "GET", "/api/grimms/live")).grimms["white-rabbit"];
  assert.equal(got.left, 5);
  assert.equal(got.base, 6);         // computed here, so the sheet never needs the table
});

test("the stage decides how many slots there are", async () => {
  await api("tester", "PUT", "/api/grimms/live/makoa", { ...FULL, stage: "invoked" });
  assert.equal((await api("tester", "GET", "/api/grimms/live")).grimms.makoa.base, 3);

  await api("tester", "PUT", "/api/grimms/live/makoa", { ...FULL, stage: "dormant" });
  const g = (await api("tester", "GET", "/api/grimms/live")).grimms.makoa;
  assert.equal(g.base, 0);
  assert.equal(g.left, 0);           // a Dormant Grimm has none
});

test("a base slot is spent before a forced one, and given back the other way round", async () => {
  await api("tester", "PUT", "/api/grimms/live/thanatos", { ...FULL, used: 5, temp: 1 });

  let r = await api("tester", "POST", "/api/grimms/live/thanatos/slots", { delta: 1 });
  assert.equal(r.live.used, 6);                  // the last ordinary slot goes first
  assert.equal(r.live.tempUsed, 0);
  r = await api("tester", "POST", "/api/grimms/live/thanatos/slots", { delta: 1 });
  assert.equal(r.live.tempUsed, 1);              // and only then the one bought with Exhaustion
  assert.equal(r.live.left, 0);

  // Back the other way: the ordinary slots are made whole first, so restoring never quietly turns
  // a slot someone paid Exhaustion for into a free one.
  r = await api("tester", "POST", "/api/grimms/live/thanatos/slots", { delta: -1 });
  assert.equal(r.live.used, 5);
  assert.equal(r.live.tempUsed, 1);
});

test("what is not there cannot be spent, and what is full cannot be restored", async () => {
  await api("tester", "PUT", "/api/grimms/live/vidarr", { ...FULL, stage: "invoked", used: 3 });
  const spent = await api("tester", "POST", "/api/grimms/live/vidarr/slots", { delta: 1 });
  assert.equal(spent.status, 409);
  assert.match(spent.error, /Force the Grimm/);
  assert.equal((await api("tester", "GET", "/api/grimms/live")).grimms.vidarr.used, 3);   // unmoved

  await api("tester", "PUT", "/api/grimms/live/vidarr", { ...FULL, stage: "invoked" });
  assert.equal((await api("tester", "POST", "/api/grimms/live/vidarr/slots", { delta: -1 })).status, 409);
});

test("Familiar form is refused a slot from either screen", async () => {
  await api("tester", "PUT", "/api/grimms/live/rage-of-the-tiger", { ...FULL, familiar: true });
  const r = await api("tester", "POST", "/api/grimms/live/rage-of-the-tiger/slots", { delta: 1 });
  assert.equal(r.status, 409);
  assert.match(r.error, /Familiar form/);
});

test("only a real stage, a real Grimm and a single slot are accepted", async () => {
  assert.equal((await api("tester", "PUT", "/api/grimms/live/makoa", { ...FULL, stage: "ascended" })).status, 400);
  assert.equal((await api("tester", "POST", "/api/grimms/live/makoa/slots", { delta: 3 })).status, 400);
  assert.equal((await api("tester", "POST", "/api/grimms/live/makoa/slots", { delta: 0 })).status, 400);
  const bad = encodeURIComponent("../../etc/passwd");
  assert.equal((await api("tester", "PUT", `/api/grimms/live/${bad}`, FULL)).status, 400);
});

// A Long Rest on the character sheet restores the Grimm Slots too (Juan, 2026-11-17). It restores
// the half the two screens share and stamps when it happened; everything else a long rest does —
// the effects, the round, each Grimm's own hook, the Servants' charges — stays the Companion's, and
// the stamp is how it is told to finish its own half.
test("a Long Rest gives back every slot, keeps the stage, and says when it happened", async () => {
  await api("tester", "PUT", "/api/grimms/live/makoa",
    { stage: "chained", used: 4, temp: 2, tempUsed: 1, familiar: true });

  const r = await api("tester", "POST", "/api/grimms/live/makoa/rest");
  assert.equal(r.status, 200);
  assert.equal(r.live.used, 0);
  assert.equal(r.live.temp, 0);          // the slots bought with Exhaustion go as well
  assert.equal(r.live.tempUsed, 0);
  assert.equal(r.live.stage, "chained"); // a rest does not change what the Grimm IS
  assert.equal(r.live.familiar, true);   // nor what form it is in
  assert.equal(r.live.left, 6);
  assert.ok(Date.parse(r.live.restedAt) > 0);

  const got = (await api("tester", "GET", "/api/grimms/live")).grimms.makoa;
  assert.equal(got.used, 0);
  assert.equal(got.restedAt, r.live.restedAt);

  // Spending afterwards must not lose the stamp — only another rest moves it.
  await api("tester", "POST", "/api/grimms/live/makoa/slots", { delta: 1 });
  assert.equal((await api("tester", "GET", "/api/grimms/live")).grimms.makoa.restedAt, r.live.restedAt);
});

// A Short Rest gives back no Grimm Slots. Its whole effect is the Servant charges whose own rule
// says a short rest refills them, which only the Companion knows — so the stamp IS the short rest,
// as far as anything shared is concerned.
test("a Short Rest stamps itself and touches nothing else", async () => {
  await api("tester", "PUT", "/api/grimms/live/thanatos", { ...FULL, used: 4, temp: 1, tempUsed: 1 });
  const long = await api("tester", "POST", "/api/grimms/live/thanatos/rest");   // long by default
  assert.equal(long.kind, "long");
  assert.equal(long.live.used, 0);

  await api("tester", "PUT", "/api/grimms/live/thanatos", { ...FULL, used: 4, temp: 1, tempUsed: 1 });
  const short = await api("tester", "POST", "/api/grimms/live/thanatos/rest", { kind: "short" });
  assert.equal(short.kind, "short");
  assert.equal(short.live.used, 4);             // the slots are untouched — that is the whole point
  assert.equal(short.live.temp, 1);
  assert.equal(short.live.tempUsed, 1);
  assert.ok(Date.parse(short.live.shortRestedAt) > 0);
  assert.equal(short.live.restedAt, long.live.restedAt);   // and the long stamp has not moved

  const got = (await api("tester", "GET", "/api/grimms/live")).grimms.thanatos;
  assert.equal(got.shortRestedAt, short.live.shortRestedAt);
  assert.equal(got.used, 4);
});

test("resting a Grimm the Companion has never opened is an ordinary answer", async () => {
  const r = await api("tester", "POST", "/api/grimms/live/peco-peco/rest");
  assert.equal(r.status, 200);
  assert.equal(r.live.used, 0);
  assert.equal(r.live.stage, "awakened");     // the blank's own stage, not an error

  assert.equal((await api("tester", "POST", "/api/grimms/live/not a grimm/rest")).status, 400);
  assert.equal((await api(null, "POST", "/api/grimms/live/makoa/rest")).status, 401);
});

// ── Exhaustion: one pair of numbers, not two ────────────────────────────────────────────────────
// The Companion kept its own Exhaustion and Dream Exhaustion and the character sheet kept its own,
// and they were the same two numbers (Juan, 2026-11-17). The sheet is the home — it has the ladders,
// the rest rules and the roll penalties — so the Companion writes the CHARACTER through this route,
// and the ceilings are the sheet's, not whatever the Companion happened to add.
test("the Companion writes exhaustion onto the character, and the ladders' tops hold", async () => {
  const { character } = await makeCharacter("tester", "Exhausted");

  const put = await api("tester", "PUT", "/api/me/exhaustion",
    { characterId: character.id, exhaustion: 2, dreamExhaustion: 5 });
  assert.equal(put.status, 200);
  assert.equal(put.exhaustion, 2);
  assert.equal(put.dreamExhaustion, 5);
  assert.equal(put.character.id, character.id);

  // It is the character's own sheet that moved, which is what makes it one number and not two.
  const after = (await api("tester", "GET", `/api/characters/${character.id}`)).character;
  assert.equal(after.sheet.exhaustion, 2);
  assert.equal(after.sheet.dreamExhaustion, 5);
  assert.ok(after.version > character.version);      // so an open sheet picks it up on its next tick

  // A Shackle Break closing adds 2 and 3 without looking at a ceiling. The ceiling is here — and
  // since the 2026-11-18 rework the Dream ladder's top is 6, so a 7 is refused where it used to pass.
  assert.equal((await api("tester", "PUT", "/api/me/exhaustion",
    { characterId: character.id, exhaustion: 7 })).status, 400);
  assert.equal((await api("tester", "PUT", "/api/me/exhaustion",
    { characterId: character.id, dreamExhaustion: 7 })).status, 400);
  assert.equal((await api("tester", "PUT", "/api/me/exhaustion",
    { characterId: character.id, dreamExhaustion: 9 })).status, 400);
  // 6 itself is legal — the ceiling, not past it.
  assert.equal((await api("tester", "PUT", "/api/me/exhaustion",
    { characterId: character.id, dreamExhaustion: 6 })).status, 200);
  assert.equal((await api("tester", "PUT", "/api/me/exhaustion",
    { characterId: character.id, dreamExhaustion: 5 })).status, 200);
  assert.equal((await api("tester", "PUT", "/api/me/exhaustion",
    { characterId: character.id, exhaustion: -1 })).status, 400);
  assert.equal((await api("tester", "PUT", "/api/me/exhaustion", { characterId: character.id })).status, 400);

  // Refused means unmoved, not half-written.
  const still = (await api("tester", "GET", "/api/me/character?character=" + character.id));
  assert.equal(still.exhaustion, 2);
  assert.equal(still.dreamExhaustion, 5);
});

// The Companion asked the PLAYER for its level and its Dream mod, and both decide what the Grimm
// can do — the proficiency bonus and so every DC, the roster Gate of Caelum may hold, Víðarr's
// Blood threshold, the save that closes a Shackle Break (Juan, 2026-11-18). Neither is the player's
// to set, so both are served from the character and the Companion only reads them.
test("the character's level and Dream modifier are served, and are the DM's", async () => {
  // One this account already has, rather than a new one: by here the suite has made plenty, and
  // twenty-four is the cap.
  const character = (await api("tester", "GET", "/api/characters")).characters[0];
  await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 11 });
  // Dream moves only when a campaign event is named — the route refuses it otherwise, which is the
  // ruling and not a formality.
  assert.equal((await api("dm", "PUT", `/api/characters/${character.id}/dream`, { dream: 18 })).status, 400);
  await api("dm", "PUT", `/api/characters/${character.id}/dream`,
    { dream: 18, note: "Drank from the Well of Reverie" });

  const me = await api("tester", "GET", `/api/me/character?character=${character.id}`);
  assert.equal(me.level, 11);
  assert.equal(me.dreamMod, 4);          // a Dream score of 18, through the engine

  // The level is the DM's column and has never been writable from a player's session. The point of
  // reading it here is that the Companion can stop inventing one.
  assert.equal((await api("tester", "PUT", `/api/characters/${character.id}/level`, { level: 20 })).status, 403);
  assert.equal((await api("tester", "GET", `/api/me/character?character=${character.id}`)).level, 11);

  // And it follows the DM, rather than being copied once.
  await api("dm", "PUT", `/api/characters/${character.id}/level`, { level: 12 });
  assert.equal((await api("tester", "GET", `/api/me/character?character=${character.id}`)).level, 12);
});

test("exhaustion is the account's own, and a stranger has none", async () => {
  assert.equal((await api(null, "GET", "/api/me/character")).status, 401);
  assert.equal((await api(null, "PUT", "/api/me/exhaustion", { exhaustion: 1 })).status, 401);

  // `other` has characters of its own in this suite; whatever they hold, tester's writes are not
  // theirs. The route only ever reaches the caller's own characters — there is no id to pass that
  // would make it somebody else's.
  const mine = await api("tester", "GET", "/api/me/character");
  const theirs = await api("other", "GET", "/api/me/character");
  if (mine.character && theirs.character) assert.notEqual(mine.character.id, theirs.character.id);
  const tesserId = mine.character.id;
  assert.ok(!theirs.characters.some(c => c.id === tesserId));
});

// ── The board's change stamp ────────────────────────────────────────────
// The initiative board reads a PC's hit points, AC, conditions, Wounds and slots live from their
// sheet, and it finds out that one of them moved by asking this: nine counters, a few dozen bytes,
// about once a second. The whole party is fetched only when the answer changes.
//
// Which makes this stamp the thing the board's liveness now rests on. If it ever stops moving when
// a sheet moves, the board silently stops updating — the exact failure it exists to end — so every
// writer that the board draws from is pinned here.
test("the board's change stamp moves when a sheet does, and holds still when nothing has", async () => {
  // Whichever of this account's characters is to hand — by here the suite has made plenty, and the
  // account's own ceiling of twenty-four is not what this test is about.
  const mine = (await api("tester", "GET", "/api/characters")).characters;
  const character = mine[0] || (await makeCharacter("tester", "Stamp Subject")).character;

  const first = await api("dm", "GET", "/api/initiative/rev");
  assert.equal(first.status, 200);
  assert.equal(typeof first.rev, "string");

  // Asked twice with nothing in between — the same answer, or the board would fetch the whole party
  // every second for nothing, which is what this route exists to stop.
  assert.equal((await api("dm", "GET", "/api/initiative/rev")).rev, first.rev);

  // The DM marking a Wound through the board — the vitals route every number the board writes goes
  // through. (A Wound rather than hit points because a sheet nobody has filled in has a maximum of
  // one, and what is being tested is the stamp, not the ceiling.)
  const hit = await api("dm", "PUT", `/api/characters/${character.id}/vitals`, { vitals: { wounds: 2 } });
  assert.equal(hit.status, 200);
  const afterHp = (await api("dm", "GET", "/api/initiative/rev")).rev;
  assert.notEqual(afterHp, first.rev);

  // The player saving their own sheet.
  const now = await api("tester", "GET", `/api/characters/${character.id}`);
  const saved = await api("tester", "PUT", `/api/characters/${character.id}`,
    { version: now.character.version, sheet: { ...now.character.sheet, tempHp: 7 } });
  assert.equal(saved.status, 200);
  const afterSave = (await api("dm", "GET", "/api/initiative/rev")).rev;
  assert.notEqual(afterSave, afterHp);

  // A Grimm Slot spent on either of the player's own screens — the board only ever reads those.
  await api("tester", "PUT", "/api/grimms/live/white-rabbit", { ...FULL, used: 2 });
  const afterGrimm = (await api("dm", "GET", "/api/initiative/rev")).rev;
  assert.notEqual(afterGrimm, afterSave);

  // The fight itself, so the room's screen follows the board on the same stamp.
  await api("dm", "PUT", "/api/initiative", { state: { round: 2, inCombat: true, combatants: [] } });
  assert.notEqual((await api("dm", "GET", "/api/initiative/rev")).rev, afterGrimm);

  // The whole board carries the same stamp, taken before it was read: a page must never be left
  // holding a stamp NEWER than the data it drew, or the change would never be asked for again.
  const board = await api("dm", "GET", "/api/initiative");
  assert.equal(typeof board.rev, "string");

  // A player may ask. The room's screen is a player page, and it is the one that most needs this.
  const asPlayer = await api("tester", "GET", "/api/initiative/rev");
  assert.equal(asPlayer.status, 200);
  assert.equal(typeof asPlayer.rev, "string");
  // And the player's own view of the fight carries one too.
  assert.equal(typeof (await api("tester", "GET", "/api/initiative")).rev, "string");

  // Nobody at all is still nobody.
  assert.equal((await api(null, "GET", "/api/initiative/rev")).status, 401);
});

// The fight, as every tool now reads it. The board writes the round onto every sheet at the table
// (POST /api/initiative/clock); this is where the strip at the top of each page and the Grimm
// Companion both pick it up. ⚠️ It runs LAST in this file because the clock writes to every
// character there is.
test("the fight reaches the player's own answer, and only the DM may move it", async () => {
  assert.equal((await api("tester", "POST", "/api/initiative/clock",
    { round: 9, inCombat: true, fightId: "not-yours" })).status, 403);

  let me = await api("tester", "GET", "/api/me/character");
  assert.equal(me.inCombat, false);                 // nothing running

  await api("dm", "POST", "/api/initiative/clock", { round: 1, inCombat: true, fightId: "fight-one" });
  me = await api("tester", "GET", "/api/me/character");
  assert.equal(me.inCombat, true);
  assert.equal(me.round, 1);
  assert.equal(me.fightId, "fight-one");

  await api("dm", "POST", "/api/initiative/clock", { round: 4, inCombat: true, fightId: "fight-one" });
  assert.equal((await api("tester", "GET", "/api/me/character")).round, 4);

  // A new fight carries a new id — which is what lets a page tell one from a round going by.
  await api("dm", "POST", "/api/initiative/clock", { round: 1, inCombat: true, fightId: "fight-two" });
  me = await api("tester", "GET", "/api/me/character");
  assert.equal(me.round, 1);
  assert.equal(me.fightId, "fight-two");

  await api("dm", "POST", "/api/initiative/clock", { round: 1, inCombat: false, fightId: "fight-two" });
  assert.equal((await api("tester", "GET", "/api/me/character")).inCombat, false);
});

test("one player's slots are their own, and a stranger has none", async () => {
  await api("tester", "PUT", "/api/grimms/live/white-rabbit", { ...FULL, used: 4 });
  await api("other", "PUT", "/api/grimms/live/white-rabbit", { ...FULL, used: 1 });
  assert.equal((await api("tester", "GET", "/api/grimms/live")).grimms["white-rabbit"].used, 4);
  assert.equal((await api("other", "GET", "/api/grimms/live")).grimms["white-rabbit"].used, 1);

  assert.equal((await api(null, "GET", "/api/grimms/live")).status, 401);
  assert.equal((await api(null, "POST", "/api/grimms/live/white-rabbit/slots", { delta: 1 })).status, 401);
});

// ── The record: what was drawn at the table ─────────────────────────────
// A draw is evidence, so what gets into the table matters more here than anywhere else: a row
// nobody drew is worse than a missing one, because it is averaged in silently. These try the ways
// a bad row could arrive — a Cognition that does not exist, a Ring that does not exist, a slot
// outside the ladder, the DM's own test seal — and the one way the figures could leak, which is a
// player reading the metrics that are the DM's.
const DRAW = {
  name: "Pyre", core: "fire", verum: "Fierce", ring: "offensive", subtype: "Direct Attack",
  shape: "sphere", manner: "standard", slot: 5, charLevel: 11, tier: 2, verumMod: 5, dreamMod: 2,
  dc: 20, attack: 9, damage: "8d8", damageKind: "infernal", absolute: true, save: "",
  sigils: 2, sigilCap: 4, benefits: 0,
  detail: { roll: "attack", sigils: [{ id: "water", effect: "Undertow" }] },
};

test("a player's draw is recorded whole, and comes back to the DM as the night's evidence", async () => {
  const wrote = await api("tester", "POST", "/api/seal-draws", DRAW);
  assert.equal(wrote.status, 201);
  assert.match(wrote.night, /^\d{4}-\d{2}-\d{2}$/);

  const m = await api("dm", "GET", "/api/admin/metrics");
  assert.equal(m.status, 200);
  assert.equal(m.night, wrote.night);               // no night named means the latest one
  assert.equal(m.night, m.tonight);                 // which, having just written, is tonight
  assert.ok(m.nights.some(n => n.night === wrote.night));

  const row = m.rows.find(r => r.name === "Pyre");
  assert.ok(row, "the draw is in the night's rows");
  assert.equal(row.player, "Tester");
  assert.equal(row.coreName, "Fire");               // named, not just its id
  assert.equal(row.slot, 5);
  assert.equal(row.dc, 20);
  assert.equal(row.absolute, true);
  assert.equal(row.expected, 36);                   // 8d8 — the dice mean, which is what averages
  assert.deepEqual(row.sigilNames, ["Water"]);
  assert.equal(m.summary.slots.find(s => s.slot === 5).n >= 1, true);
  assert.ok(m.summary.cores.some(c => c.name === "Fire"));
});

test("a draw that cannot be trusted is refused rather than filed", async () => {
  const no = async (body, why) => {
    const r = await api("tester", "POST", "/api/seal-draws", { ...DRAW, ...body });
    assert.equal(r.status, 400, why);
  };
  await no({ core: "nonesuch" }, "a Cognition that does not exist");
  await no({ ring: "sideways" }, "a Ring that does not exist");
  await no({ slot: 99 }, "a slot off the ladder — clamping would invent a 9th-slot seal");
  await no({ charLevel: 0 }, "a level off the ladder");

  // The soft numbers ARE clamped: the seal still went off, and the row is worth more than the
  // number is wrong. A seal with no attack roll keeps an empty column rather than "+0".
  const r = await api("tester", "POST", "/api/seal-draws",
    { ...DRAW, name: "Clamped", attack: null, dc: 900, manner: "hacked" });
  assert.equal(r.status, 201);
  const row = (await api("dm", "GET", "/api/admin/metrics")).rows.find(x => x.name === "Clamped");
  assert.equal(row.attack, null);
  assert.equal(row.dc, 60);
  assert.equal(row.manner, "standard");
});

test("the record is the players' — the DM cannot write it and a player cannot read it", async () => {
  assert.equal((await api("dm", "POST", "/api/seal-draws", DRAW)).status, 403);
  assert.equal((await api("tester", "GET", "/api/admin/metrics")).status, 403);
  assert.equal((await api("tester", "GET", "/api/admin/metrics/export?format=csv")).status, 403);
  assert.equal((await api(null, "POST", "/api/seal-draws", DRAW)).status, 401);
  assert.equal((await api(null, "GET", "/api/admin/metrics")).status, 401);
});

// A Supportive seal cast at the party logs its own draw (Juan, 2026-11-19) — it unambiguously went
// off, since the recipients' sheets are carrying what it handed them. The two ways in are one kind
// of row and differ only by `via`, so the DM can see how much of a night wrote itself.
test("a seal that logged itself on being cast says so, and is counted apart", async () => {
  await api("tester", "POST", "/api/seal-draws",
    { ...DRAW, name: "Handed over", ring: "supportive", subtype: "Ally", benefits: 2,
      detail: { ...DRAW.detail, via: "cast" } });

  const m = await api("dm", "GET", "/api/admin/metrics");
  const cast = m.rows.find(r => r.name === "Handed over");
  assert.equal(cast.via, "cast");
  assert.equal(m.rows.find(r => r.name === "Pyre").via, "drew");   // no `via` reads as a press
  assert.equal(m.summary.viaCast, m.rows.filter(r => r.via === "cast").length);
  assert.ok(m.summary.viaCast >= 1 && m.summary.viaCast < m.summary.draws);
});

test("the export carries one row per draw, with its headers", async () => {
  await api("tester", "POST", "/api/seal-draws", { ...DRAW, name: "Exported" });
  const r = await raw("dm", "GET", "/api/admin/metrics/export?night=all&format=csv");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") || "", /text\/csv/);
  assert.match(r.headers.get("content-disposition") || "", /arcanum-draws-all-nights\.csv/);
  // `text()` decodes UTF-8 and eats the leading BOM, so the header reads bare here even though the
  // bytes carry one — which is the point of sending it, for the spreadsheet that does not.
  const lines = (await r.text()).split("\r\n");
  assert.match(lines[0], /^night,at,player,character,seal,core,/);
  assert.match(lines[0], /,logged$/);            // which of the two ways each row came in
  assert.ok(lines.some(l => l.includes("Exported")));

  const j = await api("dm", "GET", "/api/admin/metrics/export");
  assert.equal(j.draws, j.rows.length);
  assert.equal(j.summary.draws, j.rows.length);
});

// ── A commander levels their own Servant (CS-116) ───────────────────────
// Juan, 2026-12-01: "Yes, up to the cap." A fresh account, so the character count and the roster
// belong to this test alone. Catrin is a vault Adventurer Soul (Bard 11, CR 15); the cap of a
// level-11 commander is CR 15, which is level 11 — so she starts AT the cap.
async function servantSetup() {
  const made = await api("dm", "POST", "/api/admin/users", { username: "caller", displayName: "Caller", password: PLAYER_PASSWORD });
  assert.equal(made.status, 201, JSON.stringify(made));
  await signIn("salomon", "caller", PLAYER_PASSWORD);
  const sal = (await makeCharacter("salomon", "Salomon")).character;
  await api("dm", "PUT", `/api/characters/${sal.id}/level`, { level: 11 });
  await api("salomon", "PUT", "/api/grimms/souls/gate-of-caelum",
    { souls: { "vault:catrin": {}, "sbchoir": { edits: { name: "Choirless Thing" } } } });
  for (const k of ["vault:catrin", "sbchoir"])
    await api("salomon", "PUT", "/api/grimms/souls/gate-of-caelum/link", { soulKey: k, characterId: sal.id });
  const catrin = (await api("salomon", "POST", "/api/grimms/souls/gate-of-caelum/vault:catrin/sheet")).character;
  const choir = (await api("salomon", "POST", "/api/grimms/souls/gate-of-caelum/sbchoir/sheet")).character;
  return { sal, catrin, choir };
}
let SERVANTS;
const servants = () => (SERVANTS ??= servantSetup());   // the promise, so a failure is not retried
const levelOf = async id => (await api("salomon", "GET", "/api/characters"))
  .characters.find(c => c.id === id).level;

test("a commander may lower their Servant and raise it back, but not past the cap", async () => {
  const { catrin } = await servants();
  assert.equal(catrin.level, 11);
  const over = await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 12 });
  assert.equal(over.status, 400);
  assert.match(over.error, /CR 17.*Max Servant CR of 15.*level 11/);
  assert.equal(await levelOf(catrin.id), 11);

  const down = await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 10 });
  assert.equal(down.status, 200);
  assert.equal(down.character.level, 10);
  const up = await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 11 });
  assert.equal(up.character.level, 11);
});

test("a commander's level-up does not issue tokens, Honor or Morality to the Servant", async () => {
  const { catrin } = await servants();
  await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 9 });
  await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 11 });
  const c = (await api("salomon", "GET", "/api/characters")).characters.find(x => x.id === catrin.id);
  assert.deepEqual(c.unspent, { honor: 0, morality: 0 });
  assert.equal((await api("salomon", "GET", `/api/characters/${catrin.id}/unlocks`)).unlocks
    .filter(u => !u.consumed_at).length, 0);
});

test("a Servant stranded above the cap can only come down", async () => {
  const { sal, catrin } = await servants();
  await api("dm", "PUT", `/api/characters/${sal.id}/level`, { level: 5 });   // cap 8: level 6
  try {
    assert.equal((await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 11 })).status, 200);   // no-op
    // A step down that is still above the cap is allowed — it is a step towards it.
    assert.equal((await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 8 })).status, 200);
    assert.equal((await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 9 })).status, 400);
  } finally {
    await api("dm", "PUT", `/api/characters/${sal.id}/level`, { level: 11 });
    await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 11 });
  }
  assert.equal(await levelOf(catrin.id), 11);
});

test("the commander route refuses a classless soul, a non-Servant, and somebody else's", async () => {
  const { sal, catrin, choir } = await servants();
  const classless = await api("salomon", "PUT", `/api/characters/${choir.id}/servant-level`, { level: 2 });
  assert.equal(classless.status, 400);
  assert.match(classless.error, /no class level/);
  // The commander's own sheet is a character, not a Servant: its level is still the DM's.
  const self = await api("salomon", "PUT", `/api/characters/${sal.id}/servant-level`, { level: 12 });
  assert.equal(self.status, 400);
  assert.equal(await levelOf(sal.id), 11);
  // Another player cannot reach it at all.
  assert.equal((await api("tester", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 10 })).status, 404);
  assert.equal((await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: 0 })).status, 400);
  assert.equal((await api("salomon", "PUT", `/api/characters/${catrin.id}/servant-level`, { level: "10" })).status, 400);
  assert.equal(await levelOf(catrin.id), 11);
});

// ── A commander's seal reaches its own Servants (CS-117) ────────────────
// Juan, 2026-12-01: "Yes they should be able." Only the CASTER's own minions — not another player's,
// and not ones answering to the same account's other character.
test("a commander's seal reaches its own Servant, and nobody else's seal does", async () => {
  const { sal, catrin } = await servants();
  const bless = { label: "Bless", benefits: [{ target: "ac", amount: 2, rounds: 10 }] };

  const mine = await api("salomon", "GET", "/api/party/roster");
  const row = mine.roster.find(r => r.id === catrin.id);
  assert.equal(row.ownerCharacterId, sal.id);
  assert.equal(row.servant, true);
  // Another player's roster never carries it.
  assert.ok(!(await api("tester", "GET", "/api/party/roster")).roster.some(r => r.id === catrin.id));

  const cast = await api("salomon", "POST", "/api/effects",
    { ...bless, fromCharacterId: sal.id, targets: [catrin.id] });
  assert.equal(cast.status, 200, JSON.stringify(cast));
  const on = (await api("salomon", "GET", `/api/characters/${catrin.id}/effects`)).effects;
  assert.ok(on.some(e => e.label === "Bless" && e.amount === 2));

  // The same account's OTHER character is not its commander, so it cannot reach it.
  const alt = (await makeCharacter("salomon", "Solomon")).character;
  assert.equal((await api("salomon", "POST", "/api/effects",
    { ...bless, fromCharacterId: alt.id, targets: [catrin.id] })).status, 400);
  // Nor can another player, from their own character.
  const t = (await api("tester", "GET", "/api/characters")).characters[0];   // tester is at 24 by now
  assert.equal((await api("tester", "POST", "/api/effects",
    { ...bless, fromCharacterId: t.id, targets: [catrin.id] })).status, 400);
  // And the commander's own reach does not leak onto the party roster.
  assert.ok(!(await api("dm", "GET", "/api/characters/party")).party.some(p => p.id === catrin.id));
  await api("salomon", "POST", `/api/characters/${alt.id}/archive`, { archived: true });
});

// ── Archive and restore (CS-117) ────────────────────────────────────────
test("archiving a commander takes its minions, and restoring brings them back", async () => {
  const { sal, catrin, choir } = await servants();
  const listed = async () => (await api("salomon", "GET", "/api/characters")).characters.map(c => c.id);

  const out = await api("salomon", "POST", `/api/characters/${sal.id}/archive`, { archived: true });
  assert.equal(out.count, 3);
  const now = await listed();
  for (const id of [sal.id, catrin.id, choir.id]) assert.ok(!now.includes(id));

  const away = (await api("salomon", "GET", "/api/characters/archived")).characters;
  assert.ok(away.find(c => c.id === catrin.id).servant);
  assert.equal(away.find(c => c.id === catrin.id).ownerCharacterId, sal.id);

  // A minion cannot come back on its own while its commander is away.
  const alone = await api("salomon", "POST", `/api/characters/${catrin.id}/archive`, { archived: false });
  assert.equal(alone.status, 400);
  assert.match(alone.error, /Restore Salomon instead/);
  // A Servant's soul keeps its sheet while it is put away — no second sheet can be made.
  const again = await api("salomon", "POST", "/api/grimms/souls/gate-of-caelum/vault:catrin/sheet");
  assert.equal(again.status, 409);
  assert.match(again.error, /archived/);
  // The Companion's copy of the numbers goes quiet, and the link stays.
  const soul = (await api("salomon", "GET", "/api/grimms/souls")).grimms["gate-of-caelum"]["vault:catrin"];
  assert.equal(soul.sheetId, catrin.id);
  assert.equal(soul.sheet, null);

  const back = await api("salomon", "POST", `/api/characters/${sal.id}/archive`, { archived: false });
  assert.equal(back.count, 3);
  const after = await listed();
  for (const id of [sal.id, catrin.id, choir.id]) assert.ok(after.includes(id));
  assert.ok((await api("salomon", "GET", "/api/grimms/souls")).grimms["gate-of-caelum"]["vault:catrin"].sheet);
});

test("a single minion archives and restores on its own, and a restore must fit under 24", async () => {
  const { choir } = await servants();
  assert.equal((await api("salomon", "POST", `/api/characters/${choir.id}/archive`, { archived: true })).count, 1);
  assert.equal((await api("salomon", "POST", `/api/characters/${choir.id}/archive`, { archived: false })).count, 1);

  // Fill the account to 24, then a restore of one more is refused, not squeezed in.
  const n = (await api("salomon", "GET", "/api/characters")).characters.length;
  const spare = (await makeCharacter("salomon", "Spare")).character;
  await api("salomon", "POST", `/api/characters/${spare.id}/archive`, { archived: true });
  const filler = [];
  for (let i = n; i < 24; i++) filler.push((await makeCharacter("salomon", `Filler ${i}`)).character.id);
  const over = await api("salomon", "POST", `/api/characters/${spare.id}/archive`, { archived: false });
  assert.equal(over.status, 400);
  assert.match(over.error, /limit is 24/);
  for (const id of filler) await api("salomon", "POST", `/api/characters/${id}/archive`, { archived: true });
});

test("another player cannot see or restore your archived characters", async () => {
  const { sal } = await servants();
  const theirs = (await api("tester", "GET", "/api/characters/archived")).characters;
  assert.ok(!theirs.some(c => c.id === sal.id));
  assert.equal((await api("tester", "POST", `/api/characters/${sal.id}/archive`, { archived: true })).status, 404);
});

// ── Minions as sub-turns on the initiative board (CS-118) ───────────────
// Juan, 2026-12-01: on-field Servants and every minion sheet · a Servant's HP is the Companion's,
// shown and never written · they act on the commander's turn, so they ride on its card.
test("the board carries a commander's on-field Servants and its minion sheets, and nothing in Limbo", async () => {
  const { sal, catrin } = await servants();
  const skel = (await makeCharacter("salomon", "Bone Page")).character;
  await api("salomon", "PUT", `/api/characters/${skel.id}/owner`, { ownerCharacterId: sal.id });
  const roster = (out) => api("salomon", "PUT", "/api/grimms/souls/gate-of-caelum", { souls: {
    "vault:catrin": { state: out ? { out: true, elite: true, hp: 41 } : {} },
    "sbchoir": { edits: { name: "Choirless Thing" }, state: {} } } });
  try {
    const card = async () => (await api("dm", "GET", "/api/characters/party")).party.find(p => p.id === sal.id);

    // Catrin in Limbo: only the sheet that is always there.
    await roster(false);
    let m = (await card()).minions;
    assert.deepEqual(m.map(x => x.name), ["Bone Page"]);
    assert.equal(m[0].hpOwner, "sheet");
    assert.ok(m[0].maxHp > 0);

    // Summoned as the Elite: first in line, at the Companion's 41, with no maximum guessed at.
    await roster(true);
    m = (await card()).minions;
    assert.deepEqual(m.map(x => x.name), ["Catrin", "Bone Page"]);
    assert.equal(m[0].hp, 41);
    assert.equal(m[0].maxHp, null);
    assert.equal(m[0].elite, true);
    assert.equal(m[0].hpOwner, "companion");
    // Her sheet's 16, plus the +2 Bless Salomon's seal put on her in the CS-117 test above — the
    // board reads a Servant's AC through the same granted effects a player's does.
    assert.equal(m[0].ac, 18);

    // The room's screen, built server-side, carries them under the commander and only there.
    const state = { round: 1, inCombat: true, turnId: `pc${sal.id}`,
      combatants: [{ id: `pc${sal.id}`, kind: "pc", charId: sal.id, init: 14 }] };
    assert.equal((await api("dm", "PUT", "/api/initiative", { state })).status, 200);
    const view = (await api("dm", "GET", "/api/initiative?view=1")).view;
    const row = view.order.find(r => r.id === `pc${sal.id}`);
    assert.deepEqual(row.minions.map(x => x.name), ["Catrin", "Bone Page"]);
    assert.equal(row.minions[0].hp.hp, 41);
    assert.equal(view.order.length, 1);        // not places in the order of their own

    // Hidden commander, hidden minions — the room is never sent them.
    await api("dm", "PUT", "/api/initiative", { state: { ...state,
      combatants: [{ ...state.combatants[0], hidden: true }] } });
    assert.equal((await api("dm", "GET", "/api/initiative?view=1")).view.order.length, 0);
  } finally {
    await roster(false);
    await api("dm", "PUT", "/api/initiative", { state: { round: 0, inCombat: false, turnId: "", combatants: [] } });
    await api("salomon", "POST", `/api/characters/${skel.id}/archive`, { archived: true });
  }
});

// ── Every Servant gets a sheet in one press (CS-119) ────────────────────
// Juan, 2026-12-01: "Can you convert all Servants into sheets?" A fresh account, so the roster and
// the 24-character count are this test's alone.
let BULK;
const bulk = () => (BULK ??= (async () => {
  await api("dm", "POST", "/api/admin/users", { username: "bulk", displayName: "Bulk", password: PLAYER_PASSWORD });
  await signIn("bulk", "bulk", PLAYER_PASSWORD);
  const sal = (await makeCharacter("bulk", "Salomon B")).character;
  const sol = (await makeCharacter("bulk", "Solomon B")).character;
  return { sal, sol };
})());
const SIX = ["vault:alaric-d-arquen", "vault:catrin", "vault:gurak", "vault:ishmar", "vault:silence", "vault:zenith"];

test("one press gives every soul here and every unassigned one a sheet, and leaves the rest alone", async () => {
  const { sal, sol } = await bulk();
  const souls = Object.fromEntries(SIX.map(k => [k, {}]));
  souls.sbwisp = { edits: { name: "Wisp" } };
  await api("bulk", "PUT", "/api/grimms/souls/gate-of-caelum", { souls });
  // Ishmar already answers to Salomon; Silence answers to Solomon and must be left to him.
  await api("bulk", "PUT", "/api/grimms/souls/gate-of-caelum/link", { soulKey: "vault:ishmar", characterId: sal.id });
  await api("bulk", "PUT", "/api/grimms/souls/gate-of-caelum/link", { soulKey: "vault:silence", characterId: sol.id });
  // And Catrin already has one, so she is not made twice.
  await api("bulk", "PUT", "/api/grimms/souls/gate-of-caelum/link", { soulKey: "vault:catrin", characterId: sal.id });
  await api("bulk", "POST", "/api/grimms/souls/gate-of-caelum/vault:catrin/sheet");

  const r = await api("bulk", "POST", "/api/grimms/souls/gate-of-caelum/sheets", { characterId: sal.id });
  assert.equal(r.status, 201, JSON.stringify(r));
  assert.deepEqual(r.made.map(m => m.name).sort(), ["Alaric D'Arquen", "Gurak", "Ishmar", "Wisp", "Zenith"]);
  assert.deepEqual(r.skipped, []);

  const bag = (await api("bulk", "GET", "/api/grimms/souls")).grimms["gate-of-caelum"];
  for (const k of [...SIX.filter(k => k !== "vault:silence"), "sbwisp"]) {
    assert.ok(bag[k].sheetId, `${k} has a sheet`);
    assert.equal(bag[k].characterId, sal.id, `${k} answers to Salomon`);
  }
  assert.equal(bag["vault:silence"].sheetId, null);            // Solomon's, untouched
  assert.equal(bag["vault:silence"].characterId, sol.id);

  // Every new sheet is Salomon's minion, so none of them reached the party roster.
  const list = (await api("bulk", "GET", "/api/characters")).characters;
  for (const m of r.made) assert.equal(list.find(c => c.id === m.id).ownerCharacterId, sal.id);
  assert.ok(!(await api("dm", "GET", "/api/characters/party")).party.some(p => r.made.some(m => m.id === p.id)));

  // A second press has nothing left to do.
  const again = await api("bulk", "POST", "/api/grimms/souls/gate-of-caelum/sheets", { characterId: sal.id });
  assert.equal(again.status, 200);
  assert.deepEqual(again.made, []);
});

test("the bulk press refuses before making anything when the sheets would not fit under 24", async () => {
  const { sal, sol } = await bulk();
  // Silence is still waiting (Solomon's); Solomon pressing would make one. Fill the account to 24.
  const n = (await api("bulk", "GET", "/api/characters")).characters.length;
  const filler = [];
  for (let i = n; i < 24; i++) filler.push((await makeCharacter("bulk", `Filler ${i}`)).character.id);
  try {
    const r = await api("bulk", "POST", "/api/grimms/souls/gate-of-caelum/sheets", { characterId: sol.id });
    assert.equal(r.status, 400);
    assert.match(r.error, /room for 0/);
    assert.equal((await api("bulk", "GET", "/api/grimms/souls")).grimms["gate-of-caelum"]["vault:silence"].sheetId, null);
  } finally {
    for (const id of filler) await api("bulk", "POST", `/api/characters/${id}/archive`, { archived: true });
  }
});

test("the bulk press is refused from a minion, from somebody else's character, and on a bad Grimm", async () => {
  const { sal } = await bulk();
  const minion = (await api("bulk", "GET", "/api/characters")).characters.find(c => c.ownerCharacterId === sal.id);
  assert.equal((await api("bulk", "POST", "/api/grimms/souls/gate-of-caelum/sheets", { characterId: minion.id })).status, 400);
  assert.equal((await api("tester", "POST", "/api/grimms/souls/gate-of-caelum/sheets", { characterId: sal.id })).status, 400);
  assert.equal((await api("bulk", "POST", "/api/grimms/souls/NOT A GRIMM/sheets", { characterId: sal.id })).status, 400);
});
