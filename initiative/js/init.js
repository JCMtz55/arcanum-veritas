// Ephemer — Initiative: the fight on the table.
//
// Modelled on what Improved Initiative got right and nothing else. Three things make that tool
// worth a screen, and all three are here:
//
//   · ONE LIST, ALWAYS IN ORDER — initiative, hit points, conditions, whose turn it is
//   · A SECOND SCREEN for the room, showing the order and not the DM's arithmetic
//   · EVERY NUMBER one keystroke away: the damage roll goes in a box and the bar moves
//
// What it does NOT copy is the statblock library. This table's monsters live in the vault as prose,
// and a creature on the board needs five things — a name, hit points, AC, a save DC and a face
// (Juan, 2026-11-12). Everything else about it is in the session note, where the DM is already
// looking. So adding one is five boxes, and the rest of the row is optional.
//
// WHAT IS DIFFERENT HERE, and it is the whole reason this is not a browser tab pointed at somebody
// else's app: the party is not typed in. A PC on this board is a POINTER at their character sheet —
// their hit points, AC, save DC, conditions, Wounds and both Exhaustions arrive live, through the
// same engine their own sheet reads, and damage typed here lands on that sheet. And when the DM
// moves the round on, every sheet at the table is told, so the three-round blessing somebody cast
// expires on the round it should rather than on the round somebody remembers.
//
// The player's face of this page is built from a DIFFERENT response (`view`, resolved server-side).
// A hidden combatant is not styled out of sight here — it was never sent. See initPlayerView in
// server/server.js.

// ═══════════════════════════════════════════════════════════
//  HELPERS
// ═══════════════════════════════════════════════════════════
const API_BASE = "../";

// `signal` is for the two requests the page makes on a timer: a fetch that never comes back must
// not be allowed to hold the next one up for the rest of the night (see the poll).
async function api(method, url, body, opts = {}) {
  const r = await fetch(API_BASE + url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: opts.signal,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}

const esc = t => String(t ?? "").replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const escQ = t => esc(t).replace(/"/g, "&quot;");
const sign = n => (Number(n) >= 0 ? "+" : "") + Number(n);
const el = id => document.getElementById(id);
const d20 = () => 1 + Math.floor(Math.random() * 20);

// A plate's URL is relative to `sheet/` — that is where the catalogue of them lives, and it does
// not guess who is reading it (the Admin board prefixes it too). This page is `initiative/`, so a
// plate served raw here asks for `initiative/img/portraits/…` and gets nothing: which is exactly
// why the party's faces were blank squares. A picture the DM dropped on a row is a data URL and is
// left alone.
const imgSrc = u => !u ? "" : /^(data:|https?:|\/|\.\.\/)/.test(u) ? u : `../sheet/${u}`;

function toast(msg) {
  const t = el("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2200);
}
function showErr(id, msg) { const e = el(id); e.textContent = msg || ""; e.hidden = !msg; }

// ═══════════════════════════════════════════════════════════
//  SIGN-IN  (the same three functions every page here has)
// ═══════════════════════════════════════════════════════════
let ME = null;

function signIn(e) {
  e.preventDefault();
  showErr("gateErr");
  api("POST", "api/login", {
    username: el("gateUser").value, password: el("gatePass").value,
  }).then(() => { el("gate").hidden = true; el("gatePass").value = ""; boot(); })
    .catch(err => showErr("gateErr", err.message));
  return false;
}
function openAccount() {
  el("acctName").textContent = ME.displayName;
  showErr("acctErr");
  el("acct").showModal();
}
function changePassword(e) {
  e.preventDefault();
  const cur = el("acctCur"), next = el("acctNew");
  api("POST", "api/password", { current: cur.value, next: next.value }).then(() => {
    cur.value = next.value = "";
    el("acct").close();
    toast("Password changed");
  }).catch(err => showErr("acctErr", err.message));
  return false;
}
function signOut() { api("POST", "api/logout").finally(() => location.reload()); }

// ═══════════════════════════════════════════════════════════
//  THE BOARD
// ═══════════════════════════════════════════════════════════
let S = null;            // the fight, as the server holds it
let PARTY = [];          // the live party cards — never written into S
let CONDS = [];          // the Condition Library — fetched on its own, never on the poll
let EMOTIONS = [];       // the campaign's Vile Emotions, from Vileness.md by way of the server
let GRADES = [];         // Demi-Nightmare · Nightling · Recurring · Primordial
let RENOWN = [];         // Remembered · Storied · Legendary · Mythic — a Reverian's scaling dial
let GRIMM_STAGES = ["dormant", "invoked", "chained", "awakened", "unveiled"];
let GRIMM_SLOTS = { dormant: 0, invoked: 3, chained: 6, awakened: 6, unveiled: 6 };
let SAVED = [];          // lineups kept for later
let ROOM = null;         // the player's view, when this page is wearing that face
let ASROOM = false;      // #player — the DM looking at what the room sees

// One writer, so there is nothing to race: the board is pushed whole, on a short debounce, and the
// poll below refuses to overwrite it while anything is in flight.
let DIRTY = false, PUSHING = false, PUSH_T = null, REDRAW = false, PUSH_FAILS = 0;

function push() {
  DIRTY = true;
  clearTimeout(PUSH_T);
  PUSH_T = setTimeout(async () => {
    PUSHING = true; DIRTY = false;
    try { S = (await api("PUT", "api/initiative", { state: S })).state; PUSH_FAILS = 0; }
    catch (err) {
      // A write that failed leaves the board DIRTY, and a dirty board refuses everything the poll
      // brings back — which is correct while there is something to send, and a board that has
      // quietly stopped updating if nothing ever sends it. So it is sent again, four times, backing
      // off; after that the DM is told rather than left looking at a frozen screen.
      DIRTY = true;
      if (++PUSH_FAILS <= 4) {
        toast(err.message);
        PUSHING = false;
        setTimeout(push, 600 * PUSH_FAILS);
        return;
      }
      DIRTY = false;           // stop refusing the server: what is on the screen is now the loser
      toast(`${err.message} — the board could not be saved, so this screen is being re-read from the server.`);
    }
    finally { PUSHING = false; }
  }, 280);
}

// The round, onto every sheet at the table. Fire-and-forget on purpose: the fight does not wait on
// seven database writes, and a sheet that misses one gets the next one four seconds later.
function pushClock() {
  if (S.clock === false) return;
  api("POST", "api/initiative/clock", { round: S.round || 1, inCombat: S.inCombat, fightId: S.fightId || "" })
    .catch(() => { /* the fight is not stopping for this */ });
}

// ── The order ──────────────────────────────────────────────
// A PC row is merged with their live card HERE, in the page, and sorted the same way the server
// sorts for the room: highest first, nobody who has not rolled above somebody who has, ties in the
// order the DM put them in. The player's view is resolved server-side instead, because that is
// where things are left out and a browser must not be trusted with that.
// ── What a turn is made of ─────────────────────────────────
// Action · Bonus Action · Movement · Reaction. MOVEMENT IS THE BOARD'S OWN for everybody — the
// character sheet's tracker counts what you SPEND and a speed is a distance, so the boot is a mark
// the DM makes and it never reaches anybody's sheet. The other three on a player's row are read
// live from theirs, and spent through the same field their own tracker writes.
//
// The same merge the server does in `econOf` for the room's screen, done again here for the DM's
// board — the same arrangement as `resolve` and `initRows` themselves, and for the same reason: the
// room's half is where the withholding happens and a browser is not trusted with it.
const TURN_SLOTS = ["action", "bonus", "move", "reaction"];
const MON_ALLOW = { action: 1, bonus: 1, move: 1, reaction: 1 };
// How many of each THIS creature gets. One of each unless the DM has said otherwise — a hasted
// ogre, something written with two Reactions, an ooze with none at all. A PC's three are their
// sheet's and are not settable here; their movement is one, like everybody's.
const turnMaxOf = c => Object.fromEntries(TURN_SLOTS.map(k =>
  [k, Math.max(0, Math.min(4, Number(c?.turnMax?.[k] ?? MON_ALLOW[k])))]));

function econOf(c, card) {
  if (c.kind === "event") return null;
  const move = c.turn?.move || 0;
  if (c.kind !== "pc") {
    const allow = turnMaxOf(c);
    const used = Object.fromEntries(TURN_SLOTS.map(k =>
      [k, Math.min(allow[k], Math.max(0, c.turn?.[k] || 0))]));
    return { allow, used };
  }
  const a = card?.turn?.allow || {}, u = card?.turn?.used || {};
  return {
    allow: { action: a.action ?? 1, bonus: a.bonus ?? 1, move: 1, reaction: a.reaction ?? 1 },
    used: { action: u.action || 0, bonus: u.bonus || 0, move, reaction: u.reaction || 0 },
  };
}

function resolve() {
  const byId = new Map(PARTY.map(p => [p.id, p]));
  const rows = S.combatants.map(c => {
    if (c.kind !== "pc") return { ...c, player: "", econ: econOf(c) };
    const p = byId.get(c.charId);
    if (!p) return { ...c, name: "(gone)", gone: true, hp: 0, hpMax: 0, tempHp: 0, ac: null, dc: null,
                     conditions: [], down: false, player: "" };
    return {
      ...c,
      name: p.name, player: p.player, level: p.level,
      // The crop on the row; the uncropped painting is what a splash falls back to.
      img: p.portrait || p.portraitArt || "",
      artFull: p.portraitArt || p.portrait || "",
      hp: p.hp, hpMax: p.maxHp, tempHp: p.tempHp,
      ac: p.ac, dc: p.saveDc, initMod: p.initiative,
      conditions: (p.conditions || []).map(x => ({ name: typeof x === "string" ? x : x?.name, rounds: null }))
        .filter(x => x.name),
      down: p.hp <= 0,
      econ: econOf(c, p),
      wounds: p.wounds, deathSaveDC: p.deathSaveDC, fate: p.fate, grimm: p.grimm,
      exhaustion: p.exhaustion, dreamExhaustion: p.dreamExhaustion,
      dreamExhaustionName: p.dreamExhaustionName,
      round: p.round, art: p.art || {},
      // Their minions — sub-turns under this row, never places in the order (CS-118).
      minions: p.minions || [],
    };
  });
  return turnSlots(rows).sort((a, b) =>
    (a.init == null) - (b.init == null) || (b.init ?? 0) - (a.init ?? 0) ||
    (b.initMod ?? 0) - (a.initMod ?? 0) || String(a.name).localeCompare(String(b.name)) ||
    a.slot - b.slot);
}

// A boss that acts more than once a round sits in the order more than once. The extra places are
// SLOTS of the same creature — `id#1` — with an initiative of their own and the same hit points.
// Damage typed on any of them lands on the one monster, which is the whole reason this is not two
// rows the DM adds by hand and then has to keep level with each other. The server expands the room
// view the same way, from the same fields.
function turnSlots(rows) {
  const out = [];
  for (const r of rows) {
    const turns = r.kind === "pc" ? 1 : Math.max(1, r.boss?.turns || 1);
    out.push({ ...r, baseId: r.id, slot: 0, slots: turns });
    for (let i = 1; i < turns; i++)
      out.push({ ...r, id: `${r.id}#${i}`, baseId: r.id, slot: i, slots: turns,
                 init: r.boss.inits?.[i - 1] ?? null, conditions: [], counters: [] });
  }
  return out;
}

// A slot's id carries the creature's own id in front of the `#`, so everything that writes — the
// damage box, the menu, a condition — finds the one combatant behind however many places it takes.
const baseOf = id => String(id).split("#")[0];
const slotOf = id => Number(String(id).split("#")[1] || 0);
const find = id => S.combatants.find(c => c.id === baseOf(id));
const newId = () => Math.random().toString(36).slice(2, 10);

// ═══════════════════════════════════════════════════════════
//  DRAWING — the DM's board
// ═══════════════════════════════════════════════════════════
// A repaint KEEPS what is in the boxes now, along with the caret and the focus (see `paint`), so a
// poll landing mid-sentence is no longer a poll that eats the sentence — and a focused field is no
// longer a reason to stop drawing the board. It used to be the whole reason: `typing()` returned
// true for any box on the page, a draw the poll asked for was put off until the cursor left, and a
// DM who clicked into a damage box and left it there watched a board that had quietly stopped
// moving. That is the bug this is the other half of.
//
// Two things still cannot survive having their node replaced underneath them, and they are all that
// is deferred now:
//
//   · A CLICK HALFWAY THROUGH — a repaint between the press and the release leaves the release with
//     no button under it, and the click never happens. The pointer can be anywhere, so this one
//     holds the whole draw; it is over in the time it takes to let go of a mouse button.
//   · AN OPEN <select> — a grade, a Renown, a Grimm stage. The browser shuts it the moment its node
//     is replaced. That is held in `paint`, by the ONE panel the open menu is in, because a board
//     that stopped drawing the order because a dropdown in the drawer had the focus would be the
//     bug this is here to fix, wearing a smaller hat.
let POINTER = false, REDRAW_AT = 0, SOFT = false;

// The flush is a tick late on purpose, both times: the click lands in the task after `pointerup`,
// and repainting out from under it is the very thing being avoided here.
const flush = () => setTimeout(() => {
  if (REDRAW && !POINTER) draw();
}, 0);
document.addEventListener("focusout", flush);
document.addEventListener("pointerup", () => { POINTER = false; flush(); });
document.addEventListener("pointercancel", () => { POINTER = false; flush(); });
document.addEventListener("pointerdown", () => { POINTER = true; });

// `soft` is a draw nobody asked for — the poll's. Everything the DM does draws at once, open menu
// or not: a dropdown that has just been picked from is a dropdown that must show what was picked.
function draw(soft) {
  if (ASROOM) return;
  if (soft && POINTER) { REDRAW = true; REDRAW_AT = REDRAW_AT || Date.now(); return; }
  REDRAW = false; REDRAW_AT = 0;
  SOFT = !!soft;
  try { drawClock(); drawOrder(); drawSide(); } finally { SOFT = false; FORCE = false; }
}

// Painting a panel only when its markup actually changed. The poll redraws every four seconds, and
// an innerHTML that writes the same string back still empties every field under it: a monster typed
// in but not yet added, a damage roll waiting on the Enter key. Nothing on this page is allowed to
// disappear because four seconds went by.
// Every twenty seconds, with the board that is fetched regardless: paint everything whether or not
// it looks unchanged. The cache below is the only thing standing between a change and the screen,
// and a board that has quietly stopped repainting is the complaint this whole file is answering —
// so there is a floor under it, and the floor is cheap.
let FORCE = false;

// ── What a repaint must not take with it ───────────────────
// A field's name ACROSS a repaint. The markup is rebuilt from scratch every time, so the node is
// never the same object twice — what has to survive is "the damage box on Milo's row", not a
// reference to it. The row's `data-id` names the row, the id or class and the aria-label name the
// box inside it, and an index settles anything still tied.
function fieldsIn(node) {
  const keys = new Map();
  const seen = {};
  for (const n of node.querySelectorAll("input, textarea, select")) {
    if (n.type === "file") continue;             // nothing in one survives being read, let alone set
    const scope = n.closest("[data-id]")?.dataset.id || "";
    const base = `${scope}|${n.id || ""}|${n.className || ""}|${n.getAttribute("aria-label") || ""}`;
    const i = seen[base] = (seen[base] ?? -1) + 1;
    keys.set(`${base}|${i}`, n);
  }
  return keys;
}

// What the MARKUP says a box holds, as against what somebody has typed into it. A box the markup
// gives no value at all — the damage box — is the DM's the moment there is anything in it.
const asWritten = n => n.tagName === "SELECT"
  ? (n.querySelector("option[selected]")?.value ?? n.querySelector("option")?.value ?? "")
  : (n.getAttribute("value") ?? "");

function paint(id, html) {
  const node = el(id);
  if (!node) return;
  // What was last painted is remembered ON THE NODE rather than in a table beside it. The node can
  // be replaced underneath an id — the dialog rebuilds its whole body every time it opens — and a
  // table keyed on the id would then call a brand-new, empty panel "unchanged" and leave it empty,
  // which is what once happened to the strip of conditions already on a creature. A mark on the
  // node cannot outlive the node, so the two can never disagree about what is on the screen.
  if (!FORCE && node.__paint === html) return;

  // An OPEN dropdown, on a draw nobody asked for. Replacing its node shuts it, and nothing can put
  // it back open — so this one panel waits for the menu to be done with. Only on a soft draw: a
  // dropdown that has just been picked from is one that must show what was picked.
  if (SOFT && document.activeElement?.tagName === "SELECT" && node.contains(document.activeElement)) {
    REDRAW = true; REDRAW_AT = REDRAW_AT || Date.now();
    return;
  }

  // Everything about this panel that is the DM'S and not the server's: a damage roll waiting on the
  // Enter key, half an initiative number, the caret three characters into it, how far down the
  // library has been scrolled. None of it is in the markup and all of it is destroyed by
  // `innerHTML` — so it is lifted out here and put back below.
  //
  // THIS IS WHY THE BOARD NO LONGER STOPS UPDATING WHILE SOMEBODY TYPES. A poll used to defer its
  // whole draw until the cursor left the page, because a repaint ate what was in the boxes; a DM
  // who left the cursor in a damage box was looking at a board frozen at the moment they clicked
  // into it. A repaint that keeps the boxes needs no such deferral.
  const held = new Map();
  for (const [key, n] of fieldsIn(node)) {
    const live = n === document.activeElement;
    if (!live && n.value === asWritten(n)) continue;
    held.set(key, { value: n.value, start: n.selectionStart, end: n.selectionEnd, live });
  }
  const scrolled = node.scrollTop;

  node.innerHTML = html;
  node.__paint = html;

  if (held.size) {
    const now = fieldsIn(node);
    for (const [key, s] of held) {
      const n = now.get(key);
      if (!n) continue;                          // that row is gone — so is what was typed into it
      if (n.value !== s.value) n.value = s.value;
      if (!s.live) continue;
      n.focus({ preventScroll: true });
      // A caret is a thing only some boxes have: a checkbox or a number input throws when one is
      // set on it, and a board must not stop drawing over a caret.
      try { if (s.start != null) n.setSelectionRange(s.start, s.end); } catch (e) {}
    }
  }
  if (scrolled) node.scrollTop = scrolled;
}

function drawClock() {
  const rows = resolve();
  const turn = rows.find(r => r.id === S.turnId);
  const n = rows.filter(r => !r.hidden).length;
  el("roundPill").hidden = !S.inCombat;
  el("roundPill").innerHTML = `Round <b>${S.round}</b>`;
  paint("clock", `
    <div class="ini-rd ${S.inCombat ? "" : "off"}">
      <b>${S.inCombat ? S.round : "—"}</b><i>round</i>
    </div>
    ${S.inCombat
      ? `<button class="mini next" onclick="nextTurn()" title="Next turn — Space, N or →">Next ▸</button>
         <button class="mini" onclick="prevTurn()" title="Back one turn — B or ←">◂</button>
         <div class="ini-turn">${turn ? `<b>${esc(turn.name)}</b>${turn.player ? ` · ${esc(turn.player)}` : ""}` : "nobody"}</div>`
      : `<button class="mini next" onclick="startFight()" ${n ? "" : "disabled"}>Start the fight</button>`}
    <div class="sp"></div>
    <button class="mini ${ADDOPEN ? "on" : ""}" onclick="toggleAdd()"
      title="Who else is coming — A">${ADDOPEN ? "Add ▸" : "+ Add"}</button>
    <button class="mini" onclick="rollAll()" title="Roll initiative for every monster — R">Roll monsters</button>
    ${S.inCombat ? `<button class="mini warn" onclick="endFight()">End the fight</button>` : ""}
    <button class="mini" onclick="openRoomSettings()" title="What the room's screen shows">Room ▾</button>
    <a class="mini" href="#player" target="_blank" rel="noopener"
       title="Open the second screen — leave this on a television or a tablet">Player view ↗</a>`);
}

const hpClass = (hp, max) => !max ? "" : hp / max >= 0.6 ? "" : hp / max >= 0.3 ? "mid" : "low";

function drawOrder() {
  const rows = resolve();
  if (!rows.length) {
    paint("order", `<div class="ini-empty">Nobody is in this fight yet.
      <button class="mini" onclick="toggleAdd(true)">Open “Add to the fight”</button></div>`);
    return;
  }
  paint("order", rows.map(r => {
    // An EVENT is not a combatant. It is a place in the order with a line of text in it — the lair
    // acting, a fuse burning down, the gate opening on 20. Both its parts are edited where they
    // are: there is nothing else to it, so a dialog to change four words would be the long way
    // round. Its own colour, because at a glance it must not read as another monster.
    if (r.kind === "event") return `
      <div class="ini-row ev ${r.id === S.turnId && S.inCombat ? "on" : ""} ${r.hidden ? "off" : ""}"
           data-id="${r.id}">
        <input class="ini-init ${r.init == null ? "none" : ""}" value="${r.init == null ? "" : r.init}"
          inputmode="numeric" placeholder="on" aria-label="When ${escQ(r.name)} happens"
          onchange="setInit('${r.id}', this.value)">
        <div class="ev-mark" title="An event, not a creature">◆</div>
        <input class="ev-text" value="${escQ(r.name)}" aria-label="What happens"
          placeholder="What happens on this count"
          onchange="setEventText('${r.id}', this.value)">
        <div class="ini-tools">
          <button class="${r.hidden ? "" : "on"}" onclick="toggleHidden('${r.id}')"
            title="${r.hidden ? "Not on the room's screen" : "On the room's screen"}">${r.hidden ? "⊘" : "👁"}</button>
          <button onclick="removeRow('${r.id}')" title="Take it off the order">✕</button>
        </div>
      </div>`;
    const pc = r.kind === "pc";
    const pct = r.hpMax ? Math.max(0, Math.min(100, Math.round((r.hp / r.hpMax) * 100))) : 0;
    // A PC's own numbers are read from their sheet and are not typed here; a monster's are.
    // The LABEL under a monster's number is the reveal. There is nowhere else to put it that does
    // not cost a column, it is already sitting under the thing it governs, and it means revealing
    // an AC the table has just worked out is one click on the AC itself. Brass and underlined when
    // the room can see it. A PC's numbers are theirs and are not revealed by anybody.
    const revealed = what => (what === "ac" ? r.showAc !== false : !!r.showDc);
    // The box keeps the creature's OWN number, because that is the one the DM typed and the one he
    // corrects. What a condition is doing to it rides on the label — "AC −2" — and the room is sent
    // the sum. A PC's is not touched here: a condition on them landed on their sheet as a real
    // effect, so the number arriving from it has already moved and adding the same −2 again would
    // charge them twice.
    const stat = (v, label, what) => {
      const d = pc || r.gone ? 0 : condMod(r, what === "ac" ? "ac" : "saveDc");
      return pc || r.gone
      ? `<div class="ini-stat ${v == null ? "none" : ""}" title="${escQ(label)} — from their sheet">
           <b>${v == null ? "—" : v}</b><span>${label}</span></div>`
      : `<div class="ini-stat ${v == null ? "none" : ""} ${d ? "mod" : ""}">
           <input value="${v == null ? "" : v}" inputmode="numeric" placeholder="—"
             aria-label="${escQ(label)}" onchange="setNum('${r.id}','${what}',this.value)">
           <button class="stat-rev ${revealed(what) ? "on" : ""}"
             onclick="toggleReveal('${r.id}','${what}')" aria-pressed="${revealed(what)}"
             title="${escQ([d && v != null ? `${v} by its own sheet, ${Math.max(0, v + d)} right now.` : "",
               revealed(what) ? `The room can see this ${label}. Click to take it back.`
                 : `Hidden from the room. Click to reveal this ${label}.`].filter(Boolean).join(" "))}">${
             label}${d ? `<i>${sign(d)}</i>` : ""}</button></div>`;
    };
    return `
    <div class="ini-row ${pc ? "pc" : ""} ${r.id === S.turnId && S.inCombat ? "on" : ""}
                ${r.down ? "down" : ""} ${r.hidden ? "off" : ""} ${r.gone ? "gone" : ""}
                ${r.slot ? "slot" : ""}" data-id="${r.id}">
      <input class="ini-init ${r.init == null ? "none" : ""}" value="${r.init == null ? "" : r.init}"
        inputmode="numeric" placeholder="roll" aria-label="Initiative for ${escQ(r.name)}"
        onchange="setInit('${r.id}', this.value)">
      <div class="ini-face" onclick="rowMenu('${r.id}')" title="${escQ(r.name)}">
        ${r.img ? `<img src="${escQ(imgSrc(r.img))}" alt="">` : `<span>${pc ? "◉" : "✦"}</span>`}
      </div>
      <div class="ini-id">
        <b>${esc(r.name)}${r.slots > 1 ? `<i class="ini-turnof">turn ${r.slot + 1}/${r.slots}</i>` : ""}</b>
        <span>${pc
          ? `${esc(r.player || "")}${r.level ? ` · Lv ${r.level}` : ""}${
              r.exhaustion ? ` · Exh ${r.exhaustion}` : ""}${
              r.dreamExhaustion ? ` · ${esc(r.dreamExhaustionName || "Dream")} ${r.dreamExhaustion}` : ""}`
          : `${r.nightmare?.grade ? esc(r.nightmare.grade) : r.boss ? "boss" : ""}${
              r.nightmare?.grade || r.boss ? " · " : ""}${
              r.initMod ? `init ${sign(r.initMod)}` : "monster"}${r.hidden ? " · off the screen" : ""}`}</span>
      </div>
      <div class="ini-hp">
        <div class="hpbar ${hpClass(r.hp, r.hpMax)}"><i style="width:${pct}%"></i></div>
        <div class="hpn">
          <b>${r.hp ?? 0}</b><s>/${r.hpMax || "—"}</s>
          ${r.tempHp ? `<em>+${r.tempHp}</em>` : ""}
          ${r.gone ? "" : `<label class="hit-box">
            <input class="hit" placeholder="±hp" aria-label="Damage, healing or temporary hit points for ${escQ(r.name)}"
              title="12 takes it off · +12 heals · t8 temporary · =40 sets it"
              onkeydown="if(event.key==='Enter'){hit('${r.id}',this.value);this.value=''}">
            <i class="hit-key">12 hurt · +12 heal · t8 temp · =40 set</i></label>`}
        </div>
      </div>
      ${stat(r.ac, "AC", "ac")}
      ${stat(r.dc, "DC", "dc")}
      <div class="ini-con">
        ${pc ? woundChip(r) + grimmChip(r) : ""}
        ${r.slot ? "" : trackChips(r)}
        ${(r.conditions || []).map(c => condChip(r.id, c)).join("")}
        ${r.slot ? "" : `<button class="chip add" onclick="openConditions('${r.id}')" title="Add a condition">+</button>`}
      </div>
      ${econPips(r)}
      <div class="ini-tools">
        <button class="${r.hidden ? "" : "on"}" onclick="toggleHidden('${r.id}')"
          title="${r.hidden ? "Not on the room's screen" : "On the room's screen"}">${r.hidden ? "⊘" : "👁"}</button>
        <button onclick="rowMenu('${r.id}')" title="More">⋯</button>
        <button class="row-x" onclick="quickRemove('${r.id}')"
          title="Take ${escQ(r.name)} off the board">✕</button>
      </div>
      ${r.note ? `<div class="ini-note">${esc(r.note)}</div>` : ""}
    </div>${minionRows(r)}`;
  }).join(""));
}

// ── A commander's minions, as sub-turns (CS-118) ───────────
// They act on their commander's turn, straight after them (Juan, 2026-12-01), so they are drawn
// UNDER that row and light up with it — never a place of their own in the order, so Next never
// lands on one and nothing about turns, rounds or the room's queue had to change.
//   · A minion SHEET is hurt here, through its own vitals, like a player.
//   · A SERVANT's hit points on the field are the Grimm Companion's: shown, never written. The
//     server sends no maximum for one, because the Elite and the missing-party bonus that move it
//     live only in the Companion — a bar drawn against a guess would be a wrong bar.
function minionRows(r) {
  if (r.kind !== "pc" || r.gone || r.slot || !(r.minions || []).length) return "";
  const on = r.id === S.turnId && S.inCombat;
  return `<div class="ini-subs ${on ? "on" : ""} ${r.hidden ? "off" : ""}">${r.minions.map(m => {
    const sheet = m.hpOwner === "sheet";
    const pct = sheet && m.maxHp ? Math.max(0, Math.min(100, Math.round((m.hp / m.maxHp) * 100))) : 0;
    const tag = m.kind === "servant"
      ? [m.elite ? "Elite" : "", "Servant", m.form ? `${m.form} form` : ""].filter(Boolean).join(" · ")
      : "minion";
    return `<div class="ini-sub ${m.hp === 0 ? "down" : ""}" data-key="${escQ(m.key)}">
      <span class="sub-of" aria-hidden="true">↳</span>
      <div class="ini-face sm">${m.portrait ? `<img src="${escQ(imgSrc(m.portrait))}" alt="">`
        : `<span>${m.kind === "servant" ? "◈" : "◉"}</span>`}</div>
      <div class="ini-id"><b>${esc(m.name)}</b><span>${esc(tag)} of ${esc(r.name)}</span></div>
      <div class="ini-hp">
        ${sheet ? `<div class="hpbar ${hpClass(m.hp, m.maxHp)}"><i style="width:${pct}%"></i></div>` : ""}
        <div class="hpn">
          ${sheet
            ? `<b>${m.hp ?? 0}</b><s>/${m.maxHp || "—"}</s>${m.tempHp ? `<em>+${m.tempHp}</em>` : ""}
               <label class="hit-box">
                 <input class="hit" placeholder="±hp" aria-label="Damage, healing or temporary hit points for ${escQ(m.name)}"
                   title="12 takes it off · +12 heals · t8 temporary · =40 sets it"
                   onkeydown="if(event.key==='Enter'){hitMinion('${r.id}',${m.charId},this.value);this.value=''}">
               </label>`
            : `<b title="Its hit points on the field are the Grimm Companion's — apply damage there">${
                m.hp ?? "—"}</b><s> HP</s><i class="sub-own">in the Companion</i>`}
        </div>
      </div>
      <div class="ini-stat ${m.ac == null ? "none" : ""}" title="AC — ${sheet || m.charId ? "from its sheet" : "from its note"}">
        <b>${m.ac ?? "—"}</b><span>AC</span></div>
      <div></div>
      <div class="ini-con">${(m.conditions || []).map(c => `<span class="chip">${esc(c)}</span>`).join("")}</div>
    </div>`;
  }).join("")}</div>`;
}

// ── The turn's four ────────────────────────────────────────
// Drawn rather than lettered, because this is read at a glance in the middle of a round and at six
// feet on the room's screen: two swords is the Action, one is the Bonus Action, a boot is the
// movement, a bolt is the Reaction. Inline rather than from the sheet's icon set — that one is Font
// Awesome, loaded by the builder, and pulling a webfont onto a television for four glyphs is a
// webfont on a television.
const TURN_ICON = {
  action: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round"><path d="M20 4 9 15"/><path d="m5.5 14.5 4 4"/>
      <path d="M4 4l11 11"/><path d="m18.5 14.5-4 4"/></svg>`,
  bonus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round"><path d="M19 4 9 14"/><path d="m5.5 13.5 5 5"/>
      <path d="M7 17 4 20"/></svg>`,
  // The boot took four tries. A short foot and a square corner read as a CHAIR at any size — what
  // makes it a boot is a narrow shaft, a foot three times as long as the shaft is wide, and the
  // sole drawn as its own bar underneath.
  move: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.4 2.8h4.4v8.8c0 .7.4 1.3 1 1.6
      l6.2 2.9c1.4.6 2.3 2 2.3 3.5v.4H7.4z"/><path d="M6.4 18.9h16v2.3h-16z"/></svg>`,
  reaction: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13.6 2 4 13.4h5.4L8.4 22 20 9.6h-6z"/></svg>`,
};
const TURN_NAME = { action: "Action", bonus: "Bonus Action", move: "Movement", reaction: "Reaction" };

// One row's four. A pip per slot the creature is ALLOWED — which is not always one, since Haste
// grants an Action and a Grimm may grant a second Reaction, and a player's allowance is whatever
// their own sheet says it is. Click spends, shift-click gives it back: the same gesture as every
// other chip on this row, because mid-fight a second menu is a thing nobody opens.
function econPips(r) {
  const e = r.econ;
  if (!e) return "";
  const pc = r.kind === "pc";
  return `<div class="ini-econ">${TURN_SLOTS.map(k => {
    const allow = Math.max(0, e.allow[k] || 0), used = Math.max(0, e.used[k] || 0);
    if (!allow) return "";
    const left = Math.max(0, allow - used);
    const where = k === "move" ? "on the board" : pc ? "on their sheet" : "on the board";
    return `<button class="ep ${left ? "" : "spent"} ${allow > 1 ? "many" : ""}"
      onclick="spendTurn('${r.id}','${k}',event)"
      title="${escQ(`${TURN_NAME[k]} — ${left} of ${allow} left, ${where}. Click to spend one, shift-click to give one back.`)}"
      aria-label="${escQ(`${TURN_NAME[k]}, ${left} of ${allow} left`)}">${TURN_ICON[k]}${
      allow > 1 ? `<i>${left}</i>` : ""}</button>`;
  }).join("")}</div>`;
}

// Spending one. A monster's four and ANYBODY's movement live on the board; a player's other three
// are their sheet's, written through the same vitals route the hit box writes hit points with — so
// the number the DM clicks is the number on the player's own screen, not a second opinion about it.
async function spendTurn(id, kind, ev) {
  const c = find(id);
  const r = resolve().find(x => x.id === id);
  if (!c || !r?.econ) return;
  const back = ev?.shiftKey;
  const allow = r.econ.allow[kind] || 0;
  const now = r.econ.used[kind] || 0;
  const next = Math.max(0, Math.min(allow, now + (back ? -1 : 1)));
  if (next === now) return toast(back ? `${r.name} has not spent that.` : `${r.name} has no ${TURN_NAME[kind]} left.`);

  if (c.kind === "pc" && kind !== "move") {
    // The whole of `used`, because the sheet holds it as one object and sending a single key would
    // be read as "and nothing else is spent".
    const used = { ...r.econ.used, [kind]: next };
    delete used.move;                        // never theirs — the boot is the board's mark
    try { await api("PUT", `api/characters/${c.charId}/vitals`, { vitals: { used }, note: "initiative board" }); }
    catch (err) { return toast(err.message); }
    await pull(); draw();
    return;
  }
  c.turn = { ...(c.turn || {}), [kind]: next };
  push(); draw();
}

// A fresh turn when it comes round again. Only what the BOARD holds — a player's own three are
// handed back by their sheet when the round it is on moves forward, which this board already
// drives, and reaching into their sheet to do it again here would be two hands on one tracker.
function freshTurn(id) {
  const c = find(id ? String(id).split("#")[0] : "");
  if (!c || c.kind === "event") return;
  c.turn = c.kind === "pc" ? { ...(c.turn || {}), move: 0 }
                           : { action: 0, bonus: 0, move: 0, reaction: 0 };
}

// ── What a row counts ──────────────────────────────────────
// Everything here is the same chip: a word and a number, click to spend one, shift-click to put one
// back, the whole meaning on the tooltip. Wounds are a PC's and come from their sheet; the rest are
// a monster's and live on the board.
function woundChip(r) {
  const n = r.wounds || 0;
  return `<button class="chip wnd ${n ? "on" : ""}" onclick="bumpWound('${r.id}', event)"
    title="Wounds — ${n} of 20, from their sheet. Click to add one, shift-click to heal one.">W·${n}</button>`;
}

// Their Grimm Slots, read from the shared row the Companion and their sheet both write to. NOT a
// button: a slot is the player's to spend, from either of their own screens, and a third writer
// would be a third thing to race. It is here so the DM can see what the party can still afford
// before deciding whether the boss pushes them.
function grimmChip(r) {
  const g = r.grimm;
  if (!g || !g.total) return "";
  const forced = g.total - (g.base ?? g.total);
  return `<span class="chip grm flat ${g.left ? "" : "spent"}" title="${escQ(
    `${g.name || "Grimm"} — ${g.left} of ${g.total} Grimm Slot${g.total === 1 ? "" : "s"} left`
    + `${g.stage ? `, ${g.stage[0].toUpperCase()}${g.stage.slice(1)}` : ""}`
    + `${forced > 0 ? `, ${forced} of them forced` : ""}`
    + `${g.familiar ? ", in Familiar form" : ""}. Theirs to spend — this is a readout.`)}">
    G·${g.left}/${g.total}</span>`;
}

function trackChips(r) {
  const out = [];
  const b = r.boss, nm = r.nightmare;
  if (b && b.legendaryMax)
    out.push(`<button class="chip boss" onclick="spendLegendary('${r.id}', event)"
      title="Legendary Resistance — ${b.legendary} of ${b.legendaryMax} left. Click to burn one, shift-click to give it back.">
      LR ${pips(b.legendary, b.legendaryMax)}</button>`);
  if (b && b.phases > 1)
    out.push(`<button class="chip boss" onclick="nextPhase('${r.id}', event)"
      title="Phase ${b.phase} of ${b.phases}. Click for the next one, shift-click to go back.">
      ◆ ${b.phase}/${b.phases}</button>`);
  if (nm && nm.rootsMax)
    out.push(`<button class="chip nm" onclick="cutRoot('${r.id}', event)"
      title="Roots — ${nm.roots} of ${nm.rootsMax} still in the ground${
        nm.emotions?.length ? `: ${nm.emotions.join(", ")}` : ""}. Click to cut one, shift-click to put it back.">
      ⚯ ${nm.roots}/${nm.rootsMax}</button>`);
  if (nm && nm.emotions?.length)
    out.push(`<span class="chip nm flat" title="${escQ(`Root Vile Emotion${nm.emotions.length > 1 ? "s" : ""}: ${nm.emotions.join(", ")}`)}">
      ${esc(nm.emotions[0])}${nm.emotions.length > 1 ? ` +${nm.emotions.length - 1}` : ""}</span>`);
  const rv = r.reverian;
  if (rv) {
    // Renown is a belief, so it answers to a better-held one: the party asserts the truer, smaller
    // memory and it drops a step on the spot. That is the template's own counterplay, and it is the
    // one number on a Reverian that moves without anybody rolling damage.
    out.push(`<button class="chip rev" onclick="bumpRenown('${r.id}', event)"
      title="Renown ${rv.renown} of ${rv.renownMax}${RENOWN[rv.renown - 1] ? ` — ${RENOWN[rv.renown - 1]}` : ""}${
        rv.renown < rv.renownMax ? ". It has been argued down." : ""}. Click to argue it down a step, shift-click to put it back.">
      R·${rv.renown}${rv.renown < rv.renownMax ? `/${rv.renownMax}` : ""}</button>`);
    if (rv.shadow)
      out.push(`<span class="chip rev flat" title="Shadow Reverian — worn down to silhouette and function. Subtraction costs it nothing.">Shadow</span>`);
    // Subtraction. The first time below half its Detail and again below a quarter it permanently
    // loses a trait — the easiest thing in the whole template to miss while a fight is running, so
    // the row asks rather than waiting to be remembered. A Shadow is never asked: it has nothing
    // particular left to take.
    const due = !rv.shadow && r.hpMax
      ? (r.hp < r.hpMax / 2 && !rv.subtracted.includes("half") ? "half"
       : r.hp < r.hpMax / 4 && !rv.subtracted.includes("quarter") ? "quarter" : "")
      : "";
    if (due)
      out.push(`<button class="chip sub" onclick="paySubtraction('${r.id}','${due}')"
        title="Subtraction — it has dropped below ${due === "half" ? "half" : "a quarter"} of its Detail and permanently loses one trait, action, reaction or maneuver of your choice, gone from the memory for good. Click once you have taken it off.">
        ⚠ Subtract</button>`);
  }
  // A monster's own Grimm. Unlike the party's, this one IS a button — it is the DM's to spend.
  // ⚠️ `kind` matters: a PC row carries `grimm` too, and theirs is a READOUT of the row their own
  // two screens write to. Without this guard the party's pool drew here as well, as something the
  // DM could spend out from under them.
  const gr = r.kind === "npc" ? r.grimm : null;
  if (gr && gr.total)
    out.push(`<button class="chip grm" onclick="spendGrimmSlot('${r.id}', event)"
      title="${escQ(`${gr.name || "Grimm"} — ${gr.left} of ${gr.total} Grimm Slot${gr.total === 1 ? "" : "s"} left`
        + `${gr.stage ? `, ${gr.stage[0].toUpperCase()}${gr.stage.slice(1)}` : ""}`
        + `. Click to spend one, shift-click to give one back.`)}">
      G ${pips(gr.left, gr.total)}</button>`);
  for (const c of r.counters || [])
    out.push(`<button class="chip ctr ${c.show ? "shown" : ""}" onclick="bumpCounter('${r.id}','${escQ(c.id)}', event)"
      title="${escQ(`${c.name}${c.why ? ` — ${c.why}` : ""}. Click to take one off, shift-click to put one back.`
        + (c.show ? " On the room's screen." : ""))}">
      ${esc(c.name)} ${c.max ? pips(c.n, c.max) : c.n}${c.show ? `<i class="ctr-eye">👁</i>` : ""}</button>`);
  return out.join("");
}

// Pips while there are few enough to read at a glance, a number once there are not.
const pips = (n, max) => max > 6 ? `${n}/${max}`
  : "●".repeat(Math.max(0, n)) + "○".repeat(Math.max(0, max - n));

// ── Who else is coming ─────────────────────────────────────
let PIC = "";        // the picture waiting on the add form, as a data URL

// The drawer. Shut by default — most of a session is somebody's turn, not somebody arriving — and
// remembered per browser, because the DM who keeps it open keeps it open all evening.
let ADDOPEN = false;
try { ADDOPEN = localStorage.getItem("ini.add") === "1"; } catch (e) {}

function toggleAdd(want) {
  ADDOPEN = want === undefined ? !ADDOPEN : !!want;
  // A field inside a shut drawer keeps the cursor, and the keyboard would then hand every key to a
  // box nobody can see — including the A that is meant to open the drawer again.
  if (!ADDOPEN && el("side")?.contains(document.activeElement)) document.activeElement.blur();
  document.body.classList.toggle("add-open", ADDOPEN);
  try { localStorage.setItem("ini.add", ADDOPEN ? "1" : "0"); } catch (e) {}
  drawClock();                                   // the button in the clock shows which way it is
  if (ADDOPEN) setTimeout(() => el("aName")?.focus(), 190);
}

// ── The drawer's four tabs ─────────────────────────────────
// There are four ways somebody joins a fight, and a DM reaches for exactly one of them at a time:
// the party, a creature out of the library, one typed in by hand, or a whole lineup brought back.
// Stacking all four down one scrolling column is what made this drawer a pile — so it shows one.
const TABS = [
  { id: "party",   label: "Party",   pane: "paneParty" },
  { id: "lib",     label: "Library", pane: "paneLib" },
  { id: "new",     label: "New",     pane: "add" },
  { id: "lineups", label: "Lineups", pane: "paneLineups" },
];
let SIDETAB = "party";
try { SIDETAB = localStorage.getItem("ini.tab") || "party"; } catch (e) {}
if (!TABS.some(t => t.id === SIDETAB)) SIDETAB = "party";

function setTab(t) {
  SIDETAB = t;
  try { localStorage.setItem("ini.tab", t); } catch (e) {}
  drawSide();
  // Straight into the box this tab exists for. A tab that needs a second click before you can type
  // is a tab that has not actually saved anybody a step.
  if (t === "lib") setTimeout(() => el("libQ")?.focus(), 20);
  if (t === "new") setTimeout(() => el(NEWMODE === "event" ? "evInit" : "aName")?.focus(), 20);
}

// Who is not on the board yet. Read once per draw and handed down, because three of the four panes
// want it and recomputing it in each is three chances for them to disagree.
const partyAway = () => {
  const on = new Set(S.combatants.filter(c => c.kind === "pc").map(c => c.charId));
  return PARTY.filter(p => !on.has(p.id));
};

function drawSide() {
  const away = partyAway();
  const n = { party: away.length, lib: LIB.length, new: 0, lineups: SAVED.length };
  paint("sideTabs", TABS.map(t => `<button class="side-tab ${t.id === SIDETAB ? "on" : ""}"
      role="tab" aria-selected="${t.id === SIDETAB}" onclick="setTab('${t.id}')">
      ${t.label}${n[t.id] ? `<i>${n[t.id]}</i>` : ""}</button>`).join(""));
  for (const t of TABS) el(t.pane).hidden = t.id !== SIDETAB;

  // Only the pane on the screen is drawn. The others are repainted the moment they are opened, so
  // nothing is stale and three quarters of this work never happens.
  if (SIDETAB === "party") drawParty(away);
  else if (SIDETAB === "lib") drawLib();
  else if (SIDETAB === "new") drawAdd();
  else drawLineupsPane();

  paint("sideFt", `<span class="side-ct">${S.combatants.length
      ? `${S.combatants.length} in the fight` : "Nobody in the fight yet"}</span>
    ${S.combatants.length ? `<button class="mini warn" onclick="clearBoard()">Clear the board</button>` : ""}`);
}

// ── The party ──────────────────────────────────────────────
// Everyone at the table, whether they are on the board or not: the ones already in are shown greyed
// rather than hidden, so the pane answers "who is missing" at a glance instead of only "who is left".
function drawParty(away) {
  const off = new Set(away.map(p => p.id));
  paint("paneParty", !PARTY.length
    ? `<p class="side-none">Nobody is at the table yet. Characters appear here as soon as their
       sheets exist.</p>`
    : `${away.length
        ? `<button class="mini go side-all" onclick="addParty()">+ ${away.length === PARTY.length
            ? "The whole party" : `The ${away.length} not on yet`}</button>`
        : `<p class="side-none">The whole party is on the board.</p>`}
      <div class="side-list">${PARTY.map(p => {
        const on = !off.has(p.id);
        return `<button class="lib-pick ${on ? "used" : ""}" ${on ? "disabled" : ""}
            onclick="addPc(${p.id})"
            title="${on ? `${escQ(p.name)} is already on the board` : `Add ${escQ(p.name)}`}">
            <span class="lib-face">${p.portrait
              ? `<img src="${escQ(imgSrc(p.portrait))}" alt="">` : "<i>◉</i>"}</span>
            <span class="lib-txt"><b>${esc(p.name)}</b>
              <i>${esc(p.player || "")}${p.level ? ` · Lv ${p.level}` : ""}</i></span>
            ${on ? `<span class="side-on">on</span>` : ""}</button>`;
      }).join("")}</div>`);
}

// Two things get typed in rather than picked: a monster, and an event — a place in the order that
// is not a creature at all. Same tab, because both answer "there is something else in this fight".
let NEWMODE = "monster";
try { NEWMODE = localStorage.getItem("ini.newmode") || "monster"; } catch (e) {}
if (NEWMODE !== "event") NEWMODE = "monster";

function setNewMode(m) {
  NEWMODE = m;
  try { localStorage.setItem("ini.newmode", m); } catch (e) {}
  drawAdd();
  setTimeout(() => el(m === "event" ? "evInit" : "aName")?.focus(), 20);
}

function drawAdd() {
  // What is already typed is rendered back in, because this panel is also redrawn when a picture is
  // chosen — half a monster typed in must not vanish because the DM picked its face second.
  const keep = id => { const n = el(id); return n ? escQ(n.value) : ""; };
  const modes = `<div class="new-modes">${[["monster", "Monster"], ["event", "Event"]]
    .map(([m, l]) => `<button class="new-mode ${NEWMODE === m ? "on" : ""}"
      onclick="setNewMode('${m}')">${l}</button>`).join("")}</div>`;

  if (NEWMODE === "event") {
    paint("add", `${modes}
      <div class="ini-form">
        <div class="ini-f w-n"><label for="evInit">On</label>
          <input id="evInit" value="${keep("evInit")}" inputmode="numeric" placeholder="20"
            onkeydown="if(event.key==='Enter')document.getElementById('evText').focus()"></div>
        <div class="ini-f w-name"><label for="evText">What happens</label>
          <input id="evText" value="${keep("evText")}"
            placeholder="The lair acts — vines take the floor"
            onkeydown="if(event.key==='Enter')addEvent()"></div>
        <button class="mini go" onclick="addEvent()">Add</button>
      </div>
      <p class="hint side-hint">A place in the order that is <b>not a creature</b> — the lair
        acting, a fuse burning down, the tide coming in, the gate opening on 20. Nothing rolls for
        it and nothing can hit it. Leave the number empty and it waits at the bottom until you give
        it one. The 👁 on its row keeps one off the room's screen until you want it seen.</p>`);
    return;
  }

  paint("add", `${modes}
    <div class="ini-form">
      <label class="ini-pic" title="A face for the room's screen">
        ${PIC ? `<img src="${escQ(PIC)}" alt="">` : "✛"}
        <input type="file" accept="image/*" onchange="takePicture(this)">
      </label>
      <div class="ini-f w-name"><label for="aName">Name</label>
        <input id="aName" value="${keep("aName")}" placeholder="Glassling"
          onkeydown="if(event.key==='Enter')addNpc()"></div>
      <div class="ini-f w-n"><label for="aHp">HP</label>
        <input id="aHp" value="${keep("aHp")}" inputmode="numeric" placeholder="132"></div>
      <div class="ini-f w-n"><label for="aAc">AC</label>
        <input id="aAc" value="${keep("aAc")}" inputmode="numeric" placeholder="19"></div>
      <div class="ini-f w-n"><label for="aDc">DC</label>
        <input id="aDc" value="${keep("aDc")}" inputmode="numeric" placeholder="16"></div>
      <div class="ini-f w-n"><label for="aMod">Init</label>
        <input id="aMod" value="${keep("aMod")}" inputmode="numeric" placeholder="+5"></div>
      <div class="ini-f w-n"><label for="aN">How many</label>
        <input id="aN" value="${keep("aN")}" inputmode="numeric" placeholder="1"></div>
      <button class="mini go" onclick="addNpc()">Add</button>
    </div>
    ${optionBlocks("a")}
    <p class="hint side-hint">Anything typed here can be kept afterwards — the row's ⋯ menu has
      <b>Save to the library</b>.</p>`);
}

// ── The two switches ───────────────────────────────────────
// Shut, a monster is still five boxes. Thrown, they are the two kinds of creature this campaign
// builds a night around: the boss the fight is about, and a Nightmare, which is a Denizen corrupted
// by Vile Emotions and is fought by cutting what roots it here.
//
// The same block is the add form's and the row menu's, with a prefix so the two sets of fields can
// be on the page at once. Their open/shut state is held here rather than in the DOM, because this
// panel is repainted whenever the poll comes back and a <details> would spring shut under the DM.
// UNFOLDING A BLOCK IS NOT TURNING IT ON. They used to be one flag, so opening Boss to look at what
// it offered quietly made the monster a boss, and there was no way to keep a block open while it was
// off. Each block now has two states: `open` is whether you can see its fields, `on` is whether they
// are applied to the monster at all. Nothing in a block that is Off reaches the board.
//
// Three sets of them: the add form's (`a`), a row's own dialog (`e`), and a library entry's (`l`),
// which is the same monster before it has walked in.
const OPT_FIELDS = ["Lr", "Ph", "Tn", "Gr", "Rt", "Rn", "Gs", "Gn", "Gm"];
const newOpt = () => ({
  open: { boss: false, nm: false, rev: false, grimm: false },
  on:   { boss: false, nm: false, rev: false, grimm: false },
  emo: new Set(),
  shadow: false,
  // What is in the boxes, held here as well as in the DOM. A block that is ON but folded shut has no
  // fields on the page to read back, and folding one away must never quietly zero it.
  vals: {},
});
const OPT = { a: newOpt(), e: newOpt(), l: newOpt() };

function optionBlocks(p) {
  const o = OPT[p];
  const num = (id, label, val, ph) => `<div class="ini-f w-n"><label for="${p}${id}">${label}</label>
    <input id="${p}${id}" value="${val == null ? "" : val}" inputmode="numeric" placeholder="${ph}"></div>`;

  const block = (key, title, hint, body) => `
    <div class="ini-opt ${o.open[key] ? "open" : ""} ${o.on[key] ? "live" : ""}">
      <button class="opt-hd" onclick="flipOpen('${p}','${key}')">
        <i>${o.open[key] ? "▾" : "▸"}</i> ${title}${o.open[key] ? "" : `<span>${hint}</span>`}</button>
      <button class="opt-sw ${o.on[key] ? "on" : ""}" aria-pressed="${o.on[key]}"
        onclick="flipOn('${p}','${key}')"
        title="${o.on[key] ? `${title} is on this monster — click to take it off`
                           : `Off. Nothing in here is applied until this says On.`}"
        >${o.on[key] ? "On" : "Off"}</button>
      ${o.open[key] ? `<div class="opt-body">${body}</div>` : ""}
    </div>`;

  return block("boss", "Boss", "legendary resistances · phases · turns", `
      <div class="ini-form">
        ${num("Lr", "Resist.", OPTV(p, "Lr"), "3")}
        ${num("Ph", "Phases", OPTV(p, "Ph"), "2")}
        ${num("Tn", "Turns", OPTV(p, "Tn"), "1")}
      </div>
      <p class="hint">Two turns puts it in the order twice, sharing one pool of hit points.</p>`)
  + block("nm", "Nightmare", "grade · vile emotions · roots", `
      <div class="ini-form">
        <div class="ini-f"><label for="${p}Gr">Grade</label>
          <select id="${p}Gr" class="opt-sel">${["", ...GRADES].map(g =>
            `<option value="${escQ(g)}" ${OPTV(p, "Gr") === g ? "selected" : ""}>${g || "—"}</option>`).join("")}</select></div>
        ${num("Rt", "Roots", OPTV(p, "Rt"), "3")}
      </div>
      <div class="opt-emo">${EMOTIONS.map(e => `<button class="chip ${o.emo.has(e) ? "on" : ""}"
          onclick="flipEmotion('${p}','${escQ(e)}')">${esc(e)}</button>`).join("")}</div>
      <p class="hint">Its Root Vile Emotions — what it is made of, and what purifying it has to answer.</p>`)
  // A Reverian is an OVERLAY, not a creature — you take something that existed and apply what
  // remembering it did to it. Only the two numbers that MOVE during a fight are here; the rest of
  // the template is on the stat block, where it is written.
  + block("rev", "Reverian", "renown · shadow", `
      <div class="ini-form">
        <div class="ini-f"><label for="${p}Rn">Renown</label>
          <select id="${p}Rn" class="opt-sel">${RENOWN.map((r, i) => `<option value="${i + 1}"
            ${String(OPTV(p, "Rn") || "1") === String(i + 1) ? "selected" : ""}>${i + 1} — ${esc(r)}</option>`).join("")}</select></div>
        <button class="chip ${o.shadow ? "on" : ""}" onclick="flipShadow('${p}')"
          title="A Shadow Reverian is one worn down to silhouette and function. Subtraction costs it nothing — it has already lost everything particular.">Shadow</button>
      </div>
      <p class="hint">Renown is a belief, so it answers to a better-held one: on the row you can
        argue it down a step. Below half its Detail and again below a quarter it loses a trait for
        good — the row will ask you, unless it is a Shadow.</p>
      ${o.on.nm && o.on.rev ? `<p class="hint hint-warn">⚠️ In canon a Reverian is neither a Denizen
        nor a Nightmare, and anything keyed to those does nothing to it. Both are kept if you leave
        them on.</p>` : ""}`)
  // A monster that BEARS A GRIMM. The slots follow the campaign's own rule by stage, and stay
  // editable because an enemy's Grimm need not be built the way a player's is. The name is typed:
  // what an enemy bears is not necessarily one of the party's eight.
  + block("grimm", "Grimm", "stage · slots · name", `
      <div class="ini-form">
        <div class="ini-f"><label for="${p}Gs">Stage</label>
          <select id="${p}Gs" class="opt-sel" onchange="grimmStagePick('${p}')">${GRIMM_STAGES.map(s =>
            `<option value="${escQ(s)}" ${(OPTV(p, "Gs") || "awakened") === s ? "selected" : ""}>${
              s[0].toUpperCase()}${s.slice(1)} — ${GRIMM_SLOTS[s] ?? 0}</option>`).join("")}</select></div>
        ${num("Gn", "Slots", OPTV(p, "Gn"), String(GRIMM_SLOTS[OPTV(p, "Gs") || "awakened"] ?? 6))}
      </div>
      <div class="ini-form" style="margin-top:8px">
        <div class="ini-f w-name"><label for="${p}Gm">Which Grimm</label>
          <input id="${p}Gm" value="${escQ(OPTV(p, "Gm"))}" placeholder="Vidarr, or one of its own"></div>
      </div>
      <p class="hint">Picking a stage fills the slots in — Dormant 0, Invoked 3, everything above 6.
        Change the number if this one is not built that way. On the row it is a chip you spend.</p>`);
}

// Choosing a stage fills the slot box, because that is the rule — but only when the DM has not
// already typed a number of their own over it.
function grimmStagePick(p) {
  stash(p);
  const stage = OPTV(p, "Gs") || "awakened";
  const n = el(`${p}Gn`);
  if (n) { n.value = GRIMM_SLOTS[stage] ?? 0; OPT[p].vals.Gn = n.value; }
}

// What is in one of those fields — the page first, and what was stashed when the block was folded
// away second, so an Off-screen field still answers with the number the DM chose.
const OPTV = (p, id) => { const n = el(`${p}${id}`); return n ? n.value : (OPT[p].vals[id] ?? ""); };
function stash(p) {
  for (const id of OPT_FIELDS) { const n = el(`${p}${id}`); if (n) OPT[p].vals[id] = n.value; }
}
const redrawOpt = p => p === "a" ? drawAdd() : p === "l" ? drawLibEditor() : drawOptEditor();

function flipOpen(p, key) {
  stash(p);
  OPT[p].open[key] = !OPT[p].open[key];
  redrawOpt(p);
}
function flipOn(p, key) {
  stash(p);
  OPT[p].on[key] = !OPT[p].on[key];
  // Turning one on shows you what you just turned on. Turning it off leaves it open, so you can see
  // what is no longer being applied rather than having it vanish under you.
  if (OPT[p].on[key]) OPT[p].open[key] = true;
  redrawOpt(p);
}
function flipEmotion(p, e) {
  stash(p);
  OPT[p].emo.has(e) ? OPT[p].emo.delete(e) : OPT[p].emo.add(e);
  redrawOpt(p);
}
function flipShadow(p) {
  stash(p);
  OPT[p].shadow = !OPT[p].shadow;
  redrawOpt(p);
}

// Read the three blocks back out — null for any whose switch says Off, which is almost every row.
function readOptions(p) {
  const o = OPT[p];
  stash(p);
  const n = id => { const v = parseInt(OPTV(p, id), 10); return Number.isFinite(v) ? v : 0; };
  const lr = n("Lr"), roots = n("Rt");
  const renown = Math.max(1, Math.min(4, n("Rn") || 1));
  return {
    boss: o.on.boss ? { legendary: lr, legendaryMax: lr, phases: Math.max(1, n("Ph") || 1), phase: 1,
                        turns: Math.max(1, Math.min(4, n("Tn") || 1)), inits: [] } : null,
    nightmare: o.on.nm ? { grade: OPTV(p, "Gr") || "", emotions: [...o.emo], roots, rootsMax: roots } : null,
    reverian: o.on.rev ? { renown, renownMax: renown, shadow: !!o.shadow, subtracted: [] } : null,
    grimm: o.on.grimm ? (() => {
      const stage = OPTV(p, "Gs") || "awakened";
      const raw = OPTV(p, "Gn");
      const total = raw === "" ? (GRIMM_SLOTS[stage] ?? 0) : Math.max(0, Math.min(20, n("Gn")));
      return { name: OPTV(p, "Gm").trim(), stage, total, left: total };
    })() : null,
  };
}

// Load one of the three sets from a monster that already exists — a row, or a library entry.
function loadOptions(p, c) {
  const o = OPT[p];
  const b = c?.boss, nm = c?.nightmare, rv = c?.reverian, gm = c?.grimm;
  o.on = { boss: !!b, nm: !!nm, rev: !!rv, grimm: !!gm };
  o.open = { boss: !!b, nm: !!nm, rev: !!rv, grimm: !!gm };
  o.emo = new Set(nm?.emotions || []);
  o.shadow = !!rv?.shadow;
  o.vals = {
    Lr: b ? String(b.legendaryMax || 0) : "", Ph: b ? String(b.phases || 1) : "",
    Tn: b ? String(b.turns || 1) : "",
    Gr: nm?.grade || "", Rt: nm ? String(nm.rootsMax || 0) : "",
    Rn: String(rv?.renownMax || 1),
    Gs: gm?.stage || "awakened", Gn: gm ? String(gm.total || 0) : "", Gm: gm?.name || "",
  };
}

// A picture arrives as a file and leaves as a square 192px data URL. Downscaled HERE rather than
// stored whole: this blob rides in every save of the board and has to cross the room to a
// television, and a 4MB phone photo would make both of those worse for no gain at 58px.
function takePicture(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const fr = new FileReader();
  fr.onload = () => {
    const img = new Image();
    img.onload = () => {
      const side = 192, s = Math.min(img.width, img.height);
      const c = document.createElement("canvas");
      c.width = c.height = side;
      c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, side, side);
      PIC = c.toDataURL("image/jpeg", 0.78);
      drawAdd();
    };
    img.onerror = () => toast("That file is not a picture this browser can read.");
    img.src = fr.result;
  };
  fr.readAsDataURL(file);
}

// ═══════════════════════════════════════════════════════════
//  WHAT THE DM DOES
// ═══════════════════════════════════════════════════════════
function addNpc() {
  const name = el("aName").value.trim() || "Monster";
  const hp = parseInt(el("aHp").value, 10) || 0;
  const ac = el("aAc").value === "" ? null : parseInt(el("aAc").value, 10) || 0;
  const dc = el("aDc").value === "" ? null : parseInt(el("aDc").value, 10) || 0;
  const mod = parseInt(el("aMod").value, 10) || 0;
  const n = Math.max(1, Math.min(24, parseInt(el("aN").value, 10) || 1));
  if (S.combatants.length + n > 60) return toast("That is as many as one board holds.");
  const opt = readOptions("a");
  for (let i = 0; i < n; i++) {
    S.combatants.push({
      id: newId(), kind: "npc",
      // Each of four gets its OWN resistances and its own roots: they are four creatures, and a
      // counter they shared would be a counter that is wrong for three of them.
      boss: opt.boss ? { ...opt.boss, inits: [] } : null,
      nightmare: opt.nightmare ? { ...opt.nightmare, emotions: [...opt.nightmare.emotions] } : null,
      reverian: opt.reverian ? { ...opt.reverian, subtracted: [] } : null,
      grimm: opt.grimm ? { ...opt.grimm } : null,
      counters: [],
      // Four Glasslings are "Glassling 1" through "Glassling 4": the DM has to be able to say which
      // one is bleeding, and a board of four identical rows cannot answer that.
      name: n > 1 ? `${name} ${i + 1}` : name,
      img: PIC, hp, hpMax: hp, tempHp: 0, ac, dc,
      init: null, initMod: mod, conditions: [], note: "", hidden: false, down: false,
    });
  }
  PIC = "";
  for (const id of ["aName", "aHp", "aAc", "aDc", "aMod", "aN"]) el(id).value = "";
  push(); draw();
  el("aName")?.focus();
  toast(n > 1 ? `${n} × ${name} added` : `${name} added`);
}

// A place in the order that is not a creature. No roll, no hit points, nothing to hit — the number
// is typed because an event happens when the DM decided it happens.
function addEvent() {
  const text = el("evText").value.trim();
  if (!text) return toast("Say what happens.");
  const raw = el("evInit").value.trim();
  if (S.combatants.length + 1 > 60) return toast("That is as many as one board holds.");
  S.combatants.push({
    id: newId(), kind: "event", name: text.slice(0, 160),
    init: raw === "" ? null : parseInt(raw, 10) || 0, initMod: 0,
    hidden: false, note: "",
  });
  el("evText").value = ""; el("evInit").value = "";
  push(); draw();
  el("evInit")?.focus();
  toast(`“${text.slice(0, 40)}” is in the order.`);
}
function setEventText(id, v) {
  const c = find(id); if (!c) return;
  c.name = String(v).trim().slice(0, 160) || "Event";
  push(); draw();
}

function addPc(charId) {
  if (S.combatants.some(c => c.kind === "pc" && c.charId === charId)) return;
  S.combatants.push({ id: `pc${charId}`, kind: "pc", charId, init: null, initMod: 0,
                      hidden: false, note: "" });
  push(); draw();
}
function addParty() {
  for (const p of PARTY) addPc(p.id);
  toast("The party is on the board.");
}

function setInit(id, value) {
  const c = find(id); if (!c) return;
  const n = value.trim() === "" ? null : parseInt(value, 10) || 0;
  // The second turn of a boss keeps its own number, beside the first one rather than instead of it.
  const slot = slotOf(id);
  if (slot && c.boss) { c.boss.inits = c.boss.inits || []; c.boss.inits[slot - 1] = n; }
  else c.init = n;
  push(); draw();
}
function setNum(id, what, value) {
  const c = find(id); if (!c) return;
  const n = value.trim() === "" ? null : parseInt(value, 10) || 0;
  if (what === "hp") { c.hp = n ?? 0; c.hpMax = Math.max(c.hpMax || 0, c.hp); }
  else c[what] = n;
  push(); draw();
}

// The damage box. `12` takes it off, `+12` puts it back, `t8` is temporary hit points, `=40` sets
// the number outright. A PC's hit points are written to their SHEET — the board never keeps a
// second copy of them — and their own screen has it inside five seconds.
async function hit(id, raw) {
  const c = find(id); if (!c) return;
  const txt = String(raw).trim();
  if (!txt) return;
  const m = /^([+=t-]?)\s*(\d+)$/i.exec(txt);
  if (!m) return toast("Try 12, +12, t8 or =40.");
  const [, op, digits] = m, n = parseInt(digits, 10);
  const row = resolve().find(r => r.id === id);
  if (!row) return;

  // Temporary hit points REPLACE rather than stack, which is 5e's own rule and the sheet's.
  const next = op === "t" ? { tempHp: n }
    : op === "=" ? { hp: n }
    : op === "+" ? { hp: Math.min(row.hpMax || n, (row.hp || 0) + n) }
    : (() => {
        // Through the temporary pool first, then the real ones — never below zero, because a
        // monster at −7 tells the table nothing a monster at 0 does not.
        const t = Math.min(row.tempHp || 0, n);
        return { tempHp: (row.tempHp || 0) - t, hp: Math.max(0, (row.hp || 0) - (n - t)) };
      })();

  if (c.kind === "pc") {
    try { await api("PUT", `api/characters/${c.charId}/vitals`, { vitals: next, note: "initiative board" }); }
    catch (err) { return toast(err.message); }
    // Re-read, then draw OUTRIGHT rather than softly: the cursor is still in the box that was just
    // emptied, and a number that only moves once you click away looks like a hit that did not land.
    await pull();
    draw();
    return;
  }
  Object.assign(c, next);
  if (c.hp <= 0 && !c.down) { c.down = true; toast(`${c.name} is down.`); }
  if (c.hp > 0) c.down = false;
  push(); draw();
}

// The same box on a minion's sub-turn (CS-118). Only a minion that IS a sheet takes it — a Servant's
// hit points on the field are the Grimm Companion's, so its sub-turn has no box at all. Same grammar,
// same arithmetic, same vitals route a player's own row writes through.
async function hitMinion(commanderRowId, charId, raw) {
  const txt = String(raw).trim();
  if (!txt) return;
  const m = /^([+=t-]?)\s*(\d+)$/i.exec(txt);
  if (!m) return toast("Try 12, +12, t8 or =40.");
  const [, op, digits] = m, n = parseInt(digits, 10);
  const mn = (resolve().find(r => r.id === commanderRowId)?.minions || [])
    .find(x => x.charId === charId && x.hpOwner === "sheet");
  if (!mn) return;
  const next = op === "t" ? { tempHp: n }
    : op === "=" ? { hp: n }
    : op === "+" ? { hp: Math.min(mn.maxHp || n, (mn.hp || 0) + n) }
    : (() => {
        const t = Math.min(mn.tempHp || 0, n);
        return { tempHp: (mn.tempHp || 0) - t, hp: Math.max(0, (mn.hp || 0) - (n - t)) };
      })();
  try { await api("PUT", `api/characters/${charId}/vitals`, { vitals: next, note: "initiative board" }); }
  catch (err) { return toast(err.message); }
  await pull();
  draw();
}

// ── The counters, spent from the row ───────────────────────
// Click spends, shift-click gives back — one gesture per chip, because mid-fight a second menu to
// burn a Legendary Resistance is a menu that does not get used and a resistance that gets forgotten.
function spendLegendary(id, ev) {
  const c = find(id); if (!c?.boss) return;
  const back = ev?.shiftKey;
  c.boss.legendary = Math.max(0, Math.min(c.boss.legendaryMax, c.boss.legendary + (back ? 1 : -1)));
  push(); draw();
  if (!back) toast(c.boss.legendary ? `${c.name} refuses it — ${c.boss.legendary} left.`
                                    : `${c.name} has no resistance left.`);
}
function nextPhase(id, ev) {
  const c = find(id); if (!c?.boss) return;
  const step = ev?.shiftKey ? -1 : 1;
  c.boss.phase = Math.max(1, Math.min(c.boss.phases, (c.boss.phase || 1) + step));
  push(); draw();
  toast(`${c.name} — phase ${c.boss.phase} of ${c.boss.phases}.`);
}
// Argued down a step, or given back. It never goes above where it started: `renownMax` is what the
// masses held when the fight began, and nothing in the fight makes a memory bigger.
function bumpRenown(id, ev) {
  const c = find(id); if (!c?.reverian) return;
  const rv = c.reverian;
  rv.renown = ev?.shiftKey ? Math.min(rv.renownMax, rv.renown + 1) : Math.max(1, rv.renown - 1);
  push(); draw();
  if (!ev?.shiftKey) toast(`${c.name} — argued down to Renown ${rv.renown}${
    RENOWN[rv.renown - 1] ? `, ${RENOWN[rv.renown - 1]}` : ""}. It loses that row's granted trait and floors on the spot.`);
}

// Paid once and never asked again, because a trait taken off the memory is gone for good.
function paySubtraction(id, which) {
  const c = find(id); if (!c?.reverian) return;
  const rv = c.reverian;
  rv.subtracted = [...new Set([...(rv.subtracted || []), which])];
  push(); draw();
  toast("Subtraction — take one trait, action, reaction or maneuver off it for good. It does not get weaker in numbers; it gets simpler.");
}

function spendGrimmSlot(id, ev) {
  const c = find(id); if (!c?.grimm) return;
  const back = ev?.shiftKey;
  c.grimm.left = Math.max(0, Math.min(c.grimm.total, c.grimm.left + (back ? 1 : -1)));
  push(); draw();
  if (!back) toast(c.grimm.left
    ? `${c.name} spends a Grimm Slot — ${c.grimm.left} left.`
    : `${c.name} has no Grimm Slots left.`);
}

function cutRoot(id, ev) {
  const c = find(id); if (!c?.nightmare) return;
  const back = ev?.shiftKey;
  const nm = c.nightmare;
  nm.roots = Math.max(0, Math.min(nm.rootsMax, nm.roots + (back ? 1 : -1)));
  push(); draw();
  if (!back) toast(nm.roots ? `A root is cut — ${nm.roots} still in the ground.`
                            : `${c.name} has nothing left holding it here.`);
}
function bumpCounter(id, cid, ev) {
  const c = find(id); if (!c) return;
  const ctr = (c.counters || []).find(x => x.id === cid); if (!ctr) return;
  const step = ev?.shiftKey ? 1 : -1;
  ctr.n = Math.max(0, Math.min(ctr.max ?? 999, ctr.n + step));
  push(); draw();
}
// Wounds are on the PLAYER'S sheet, so this is a write to it rather than a number the board keeps.
async function bumpWound(id, ev) {
  const c = find(id); if (!c || c.kind !== "pc") return;
  const r = resolve().find(x => x.id === id); if (!r) return;
  const n = Math.max(0, Math.min(20, (r.wounds || 0) + (ev?.shiftKey ? -1 : 1)));
  if (n === (r.wounds || 0)) return;
  try { await api("PUT", `api/characters/${c.charId}/vitals`, { vitals: { wounds: n }, note: "initiative board" }); }
  catch (err) { return toast(err.message); }
  await pull(); draw();
  toast(`${r.name} — ${n} Wound${n === 1 ? "" : "s"}.`);
}

function toggleHidden(id) {
  const c = find(id); if (!c) return;
  c.hidden = !c.hidden;
  push(); draw();
  toast(c.hidden ? "Off the room's screen." : "On the room's screen.");
}

function rollOne(id) {
  const c = find(id); if (!c) return;
  const row = resolve().find(r => r.id === id);
  const n = d20() + (row?.initMod || 0);
  const slot = slotOf(id);
  if (slot && c.boss) { c.boss.inits = c.boss.inits || []; c.boss.inits[slot - 1] = n; }
  else c.init = n;
}
function rollAll() {
  // Six Redcaps roll ONCE between them: the same name and the same modifier is the same group of
  // monsters, and six separate numbers for them is six turns the DM has to remember instead of one.
  const rolled = new Map();
  for (const c of S.combatants) {
    // Monsters only. A PC rolls their own, and an EVENT happens on the count the DM chose for it —
    // rolling a d20 for the gate opening is not a thing anybody wants.
    if (c.kind !== "npc") continue;
    const row = resolve().find(r => r.id === c.id);
    if (c.init == null) {
      const key = `${String(c.name).replace(/\s+\d+$/, "")}|${row?.initMod || 0}`;
      if (!rolled.has(key)) rolled.set(key, d20() + (row?.initMod || 0));
      c.init = rolled.get(key);
    }
    // A boss's second turn is its own place in the order, so it is its own roll — grouping it with
    // the first would put the two turns back to back, which is the one thing it must not do.
    for (let i = 1; i < (c.boss?.turns || 1); i++) {
      c.boss.inits = c.boss.inits || [];
      if (c.boss.inits[i - 1] == null) {
        c.boss.inits[i - 1] = d20() + (row?.initMod || 0);
        rolled.set(`${c.id}#${i}`, c.boss.inits[i - 1]);
      }
    }
  }
  if (!rolled.size) return toast("Every monster already has a number. Clear one to re-roll it.");
  push(); draw();
  toast(`Rolled ${rolled.size} ${rolled.size === 1 ? "group" : "groups"}.`);
}

// ── The clock ──────────────────────────────────────────────
function startFight() {
  const rows = resolve();
  if (!rows.length) return;
  S.inCombat = true; S.round = 1;
  // A NEW fight, and the sheets have to be told that rather than handed a 1. Without an id of its
  // own, "start the fight" wrote round 1 under seven sheets that still said round five — they kept
  // showing the old number until their players reloaded, and whatever the last fight left running
  // was still running. The sheet ends the old fight properly when it sees an id it does not know.
  S.fightId = newId();
  S.turnId = rows[0].id;
  // Everybody walks in with a whole turn in hand, whatever last fight left on them.
  for (const c of S.combatants) freshTurn(c.id);
  push(); pushClock(); draw();
}
function endFight() {
  S.inCombat = false; S.round = 0; S.turnId = "";
  // A fuse that was counting rounds has nothing left to count.
  for (const c of S.combatants) if (c.kind !== "pc")
    c.conditions = (c.conditions || []).filter(x => x.rounds == null);
  push();
  if (S.clock !== false)
    api("POST", "api/initiative/clock", { round: 1, inCombat: false, fightId: S.fightId || "" })
      .catch(() => {});
  draw();
}
function nextTurn() {
  const rows = resolve();
  if (!rows.length) return;
  if (!S.inCombat) return startFight();
  const i = rows.findIndex(r => r.id === S.turnId);
  // A turn ARRIVING hands its creature a fresh economy — that is what "at the start of its turn"
  // means for a Reaction, and it is why nothing has to be reset by hand. Only going FORWARD: a DM
  // stepping back to correct himself must not wipe what was spent on the turn he is stepping into.
  if (i < 0) { S.turnId = rows[0].id; freshTurn(S.turnId); push(); return draw(); }
  if (i === rows.length - 1) { S.turnId = rows[0].id; freshTurn(S.turnId); newRound(S.round + 1); return; }
  S.turnId = rows[i + 1].id;
  freshTurn(S.turnId);
  push(); draw();
}
function prevTurn() {
  const rows = resolve();
  if (!rows.length || !S.inCombat) return;
  const i = rows.findIndex(r => r.id === S.turnId);
  S.turnId = rows[(i <= 0 ? rows.length : i) - 1].id;
  // Going back over the top takes the round with it, or the fight gains a round every time the DM
  // corrects themselves.
  if (i <= 0 && S.round > 1) { S.round--; pushClock(); }
  push(); draw();
}
function newRound(n) {
  S.round = n;
  // Every monster's fuses burn down one. The DM is told what went out, because a condition that
  // ended quietly is a condition that goes on being played.
  const ended = [];
  for (const c of S.combatants) {
    if (c.kind === "pc") continue;
    c.conditions = (c.conditions || []).map(x => x.rounds == null ? x : { ...x, rounds: x.rounds - 1 })
      .filter(x => { if (x.rounds != null && x.rounds <= 0) { ended.push(`${c.name}: ${x.name}`); return false; }
                     return true; });
  }
  push(); pushClock(); draw();
  toast(ended.length ? `Round ${n} — ended: ${ended.join(", ")}` : `Round ${n}`);
}

// ── The row's own menu ─────────────────────────────────────
function closeDlg() { el("dlg").close(); }
function openDlg(title, html) {
  el("dlgTitle").textContent = title;
  el("dlgBody").innerHTML = html;
  // `showModal()` on a dialog that is already open throws, and one screen inside this dialog now
  // opens another — the conditions picker opens the editor and the editor goes back. Both are the
  // same dialog with a different body, which is what this is for.
  if (!el("dlg").open) el("dlg").showModal();
}

function rowMenu(id) {
  const r = resolve().find(x => x.id === id); if (!r) return;
  const c = find(id);
  openDlg(r.name, `
    ${r.kind === "pc" ? `<p class="note">Their hit points, AC, save DC and conditions come from their
      own sheet and are not editable here — what you type in the hit box goes onto that sheet.</p>` : ""}
    <div class="line"><b>Roll initiative</b>
      <button class="mini" onclick="menuRoll('${id}')">d20 ${sign(r.initMod || 0)}</button></div>
    ${r.kind === "pc" ? `<div class="line"><b>Splash art</b>
      <span>their turn, on the room's screen</span>
      <button class="mini" onclick="openSplash(${c.charId})">Pictures…</button></div>` : ""}
    ${r.kind === "npc" ? `<div class="line"><b>How much of a turn</b>
      <span>${TURN_SLOTS.map(k => `${TURN_NAME[k]} ${turnMaxOf(c)[k]}`).join(" · ")}</span></div>
    <div class="line turnmax">${TURN_SLOTS.map(k => `
      <span class="tmg" title="${escQ(TURN_NAME[k])}">
        <button class="mini" onclick="setTurnMax('${id}','${k}',-1)"
          aria-label="One fewer ${escQ(TURN_NAME[k])}">−</button>
        <span class="tm ${turnMaxOf(c)[k] ? "" : "none"}">${TURN_ICON[k]}<i>${turnMaxOf(c)[k]}</i></span>
        <button class="mini" onclick="setTurnMax('${id}','${k}',1)"
          aria-label="One more ${escQ(TURN_NAME[k])}">+</button>
      </span>`).join("")}</div>
    <p class="note">One of each is an ordinary creature. Raise one for something hasted or written
      with two of them; take one to <b>zero</b> and it leaves the row altogether — an ooze with no
      Reaction, something rooted to the floor with no Movement. It travels with the creature into
      the library.</p>
    <div class="line"><b>Counters</b>
      <span>${(c.counters || []).length ? (c.counters || []).map(x => x.name).join(" · ") : "none yet"}</span>
      <button class="mini" onclick="openCounters('${id}')">Keep count…</button></div>
    <div class="line"><b>Boss · Nightmare · Reverian · Grimm</b>
      <span>${[c.boss && "boss", c.nightmare && (c.nightmare.grade || "nightmare"),
                c.reverian && `${c.reverian.shadow ? "shadow " : ""}reverian R·${c.reverian.renown}`,
                c.grimm && `${c.grimm.name || "grimm"} ${c.grimm.left}/${c.grimm.total}`]
        .filter(Boolean).join(" · ") || "none of the four — an ordinary monster"}</span>
      <button class="mini" onclick="openOptions('${id}')">Switches…</button></div>
    <div class="line"><b>Initiative modifier</b>
      <input class="search" style="width:70px" value="${c.initMod || 0}" inputmode="numeric"
        onchange="setNum('${id}','initMod',this.value)"></div>
    <div class="line"><b>Duplicate</b>
      <button class="mini" onclick="duplicate('${id}')">One more</button></div>
    <div class="line"><b>Keep it for next time</b>
      <span>into the Enemy Library, at full hit points</span>
      <button class="mini" onclick="saveRowToLib('${id}')">Save to the library</button></div>
    <div class="line"><b>Maximum hit points</b>
      <input class="search" style="width:80px" value="${c.hpMax || 0}" inputmode="numeric"
        onchange="setNum('${id}','hpMax',this.value)"></div>
    <div class="line"><b>Picture</b>
      <label class="mini" style="cursor:pointer">Choose…
        <input type="file" accept="image/*" hidden onchange="rowPicture('${id}', this)"></label>
      ${c.img ? `<button class="mini" onclick="setRowImg('${id}','')">Clear</button>` : ""}</div>` : ""}
    <div class="line"><b>Note</b><span>shown on the row, never in the room</span></div>
    <textarea onchange="setNote('${id}', this.value)"
      placeholder="Recharge 5–6 · breath next round · still has its Legendary Resistance"
      >${esc(c.note || "")}</textarea>
    <div class="line" style="margin-top:12px"><b>Take off the board</b>
      <button class="mini warn" onclick="removeRow('${id}')">Remove</button></div>`);
}
// How many of a kind this creature gets. Kept beside the creature rather than on the fight, so a
// monster written with two Reactions keeps them when it is saved to the library and brought back.
function setTurnMax(id, kind, delta) {
  const c = find(id);
  if (!c || c.kind !== "npc") return;
  const now = turnMaxOf(c);
  const next = Math.max(0, Math.min(4, now[kind] + delta));
  if (next === now[kind]) return;
  c.turnMax = { ...now, [kind]: next };
  // What is spent cannot outrun what is allowed — taking an allowance down to zero takes whatever
  // was spent of it with it, or the pip would come back next turn already gone.
  c.turn = { ...(c.turn || {}), [kind]: Math.min(c.turn?.[kind] || 0, next) };
  push(); draw(); rowMenu(id);
}

function menuRoll(id) { rollOne(id); push(); draw(); closeDlg(); }
function setNote(id, v) { const c = find(id); if (!c) return; c.note = String(v).slice(0, 400); push(); draw(); }
function setRowImg(id, v) { const c = find(id); if (!c) return; c.img = v; push(); draw(); closeDlg(); }
function rowPicture(id, input) {
  const keep = PIC;
  takePicture(input);
  // takePicture is asynchronous and writes PIC; wait for it, then move it onto the row.
  const t = setInterval(() => {
    if (PIC === keep) return;
    clearInterval(t);
    const img = PIC; PIC = keep;
    setRowImg(id, img);
  }, 80);
  setTimeout(() => clearInterval(t), 8000);
}
function duplicate(id) {
  const c = find(id); if (!c || c.kind !== "npc") return;
  const base = String(c.name).replace(/\s+\d+$/, "");
  const n = Math.max(1, ...S.combatants.filter(x => String(x.name || "").replace(/\s+\d+$/, "") === base)
    .map(x => parseInt(String(x.name).match(/\s+(\d+)$/)?.[1] || "1", 10)));
  // A deep copy, or the two of them would share one set of counters and one pool of resistances —
  // the second Krieger would lose a root because the first one did.
  const copy = JSON.parse(JSON.stringify(c));
  if (copy.boss) { copy.boss.legendary = copy.boss.legendaryMax; copy.boss.phase = 1; copy.boss.inits = []; }
  if (copy.nightmare) copy.nightmare.roots = copy.nightmare.rootsMax;
  if (copy.reverian) { copy.reverian.renown = copy.reverian.renownMax; copy.reverian.subtracted = []; }
  if (copy.grimm) copy.grimm.left = copy.grimm.total;
  for (const k of copy.counters || []) { k.id = newId(); if (k.max != null) k.n = k.max; }
  S.combatants.push({ ...copy, id: newId(), name: `${base} ${n + 1}`, hp: c.hpMax, tempHp: 0,
                      conditions: [], init: c.init, down: false, note: "" });
  push(); draw(); closeDlg();
}
// Whether the room may see this one's AC or its save DC. Per creature, because the moment worth
// having is the one where the table has worked a number out and the DM confirms it — not a setting
// that answers for every monster in the fight at once.
function toggleReveal(id, what) {
  const c = find(id); if (!c || c.kind !== "npc") return;
  const key = what === "ac" ? "showAc" : "showDc";
  const now = key === "showAc" ? c.showAc !== false : !!c.showDc;
  c[key] = !now;
  push(); draw();
  toast(`${c.name} — ${what.toUpperCase()} ${c[key] ? "shown to the room" : "hidden again"}.`);
}

// One click off the board. It asks first only when there is something to lose: a row that has been
// damaged, or is carrying conditions or counters. There is no undo on this page, and a half-fought
// boss removed by a stray click is not recoverable — but making every click confirm would make the
// button pointless, which is the thing it is for.
function quickRemove(id) {
  const c = find(id);
  const r = resolve().find(x => x.id === id);
  if (!c || !r) return;
  const touched = c.kind === "npc" &&
    ((c.hpMax && c.hp < c.hpMax) || (c.conditions || []).length || (c.counters || []).length);
  if (touched && !confirm(`Take ${r.name} off the board? It is at ${c.hp} of ${c.hpMax}`
      + `${(c.conditions || []).length ? `, carrying ${(c.conditions || []).map(x => x.name).join(", ")}` : ""}`
      + `. This cannot be undone.`)) return;
  removeRow(id);
  toast(`${r.name} is off the board.`);
}

function removeRow(id) {
  const base = baseOf(id);
  if (baseOf(S.turnId) === base) nextTurn();
  S.combatants = S.combatants.filter(c => c.id !== base);
  push(); draw(); closeDlg();
}
function clearBoard() {
  if (!confirm("Take everybody off the board? The lineups you saved are kept.")) return;
  const wasFighting = S.inCombat;
  S.combatants = []; S.inCombat = false; S.round = 0; S.turnId = "";
  push();
  // Clearing the board mid-fight IS ending the fight, and the sheets have to hear it — otherwise
  // seven of them sit in combat all evening waiting for a round that never comes.
  if (wasFighting && S.clock !== false)
    api("POST", "api/initiative/clock", { round: 1, inCombat: false, fightId: S.fightId || "" })
      .catch(() => {});
  draw();
}

// ── Counters: a number on a monster, and what it means ─────
// Free-form, because what a fight needs counted is different every fight — resistances left,
// charges on a relic, cultists still chanting, how many times it has eaten. The meaning is stored
// beside the number and shown on the chip's tooltip, so a board picked up an hour later still says
// what the 3 was for.
let CTR_FOR = "";
function openCounters(id) {
  CTR_FOR = id;
  const c = find(id); if (!c) return;
  const list = c.counters || [];
  openDlg(`${c.name} — counters`, `
    ${list.length ? list.map(x => `<div class="line">
        <b>${esc(x.name)}</b>
        <span>${esc(x.why || "")}</span>
        <button class="mini" onclick="setCounter('${escQ(x.id)}',-1)">−</button>
        <span class="ctr-n">${x.n}${x.max ? ` / ${x.max}` : ""}</span>
        <button class="mini" onclick="setCounter('${escQ(x.id)}',1)">+</button>
        <button class="mini ctr-show ${x.show ? "on" : ""}" onclick="toggleCounterShow('${escQ(x.id)}')"
          title="${x.show ? "On the room's screen. Click to take it back."
            : "Yours alone. Click to put it on the room's screen."}">${x.show ? "On the wall" : "Yours"}</button>
        <button class="mini warn" onclick="dropCounter('${escQ(x.id)}')">Remove</button>
      </div>`).join("")
    : `<p class="note">Nothing counted on this one yet.</p>`}
    <div class="line" style="margin-top:12px;flex-wrap:wrap">
      <input class="search" id="ctrName" style="width:130px" placeholder="Legendary Resistance">
      <input class="search" id="ctrN" style="width:56px" inputmode="numeric" placeholder="3">
      <span>of</span>
      <input class="search" id="ctrMax" style="width:56px" inputmode="numeric" placeholder="3">
      <button class="mini go" onclick="addCounter()">Add</button>
    </div>
    <input class="search" id="ctrWhy" style="width:100%;margin-top:8px"
      placeholder="What it means — burned to refuse a save">
    <p class="note">Leave “of” empty for a plain number. On the row, a click takes one off and a
      shift-click puts one back.</p>
    <p class="note"><b>Yours</b> or <b>on the wall</b>: most of these are your own bookkeeping and
      start yours. A <b>gauge the party is chasing</b> — a Break Gauge filling, a dragon's breath
      gathering — belongs on the room's screen, where it sits under the creature's name and goes
      brass when it is full. <i>A hidden counter is just recharge with extra steps.</i></p>`);
}
function addCounter() {
  const c = find(CTR_FOR); if (!c) return;
  const name = el("ctrName").value.trim();
  if (!name) return toast("Give the counter a name.");
  const n = parseInt(el("ctrN").value, 10);
  const max = parseInt(el("ctrMax").value, 10);
  c.counters = (c.counters || []).concat({
    id: newId(), name, n: Number.isFinite(n) ? n : 0,
    max: Number.isFinite(max) ? max : null, why: el("ctrWhy").value.trim(),
    // Yours until you say otherwise — see `toggleCounterShow`.
    show: false,
  });
  push(); draw(); openCounters(CTR_FOR);
}
// Whether the ROOM's screen carries this counter. Per counter rather than per creature, because a
// boss can be holding two at once and they are not the same decision: the gauge the party is
// filling is the whole point of showing it, and how many of its summons are left to arrive is not.
function toggleCounterShow(cid) {
  const c = find(CTR_FOR); if (!c) return;
  const x = (c.counters || []).find(k => k.id === cid); if (!x) return;
  x.show = !x.show;
  push(); draw(); openCounters(CTR_FOR);
  toast(`${c.name} — ${x.name} ${x.show ? "is on the room's screen." : "is yours again."}`);
}
function setCounter(cid, step) {
  const c = find(CTR_FOR); if (!c) return;
  const x = (c.counters || []).find(k => k.id === cid); if (!x) return;
  x.n = Math.max(0, Math.min(x.max ?? 999, x.n + step));
  push(); draw(); openCounters(CTR_FOR);
}
function dropCounter(cid) {
  const c = find(CTR_FOR); if (!c) return;
  c.counters = (c.counters || []).filter(k => k.id !== cid);
  push(); draw(); openCounters(CTR_FOR);
}

// ── The two switches, on a monster already on the board ────
let OPT_FOR = "";
function openOptions(id) {
  OPT_FOR = id;
  const c = find(id); if (!c) return;
  loadOptions("e", c);
  openDlg(`${c.name} — the four switches`, "");
  drawOptEditor(true);
}
// Drawn separately from the dialog's frame so flipping a switch repaints only the body — and so
// the fields keep what is typed into them, the same way the add form does.
function drawOptEditor() {
  const c = find(OPT_FOR); if (!c) return;
  const o = OPT.e, any = o.on.boss || o.on.nm || o.on.rev || o.on.grimm;
  el("dlgBody").innerHTML = `
    ${optionBlocks("e")}
    <div class="line" style="margin-top:12px">
      <b>${any ? "Keep it" : "Save"}</b>
      <span>${o.on.boss && Number(OPTV("e", "Tn")) > 1
        ? `it will sit in the order ${OPTV("e", "Tn")} times` : ""}</span>
      <button class="mini go" onclick="saveOptions()">Apply</button></div>
    <p class="note">A switch that says Off is not applied — applying with it off takes that side
      back off the monster. Resistances, roots and an argued-down Renown already spent are kept
      unless you change their number.</p>`;
}
function saveOptions() {
  const c = find(OPT_FOR); if (!c) return;
  const had = { boss: c.boss, nm: c.nightmare, rv: c.reverian, gm: c.grimm };
  const next = readOptions("e");
  if (next.boss && had.boss) {
    // What is already spent stays spent: a resistance burned this round does not come back because
    // the DM opened this dialog to add a phase.
    next.boss.legendary = Math.min(had.boss.legendary, next.boss.legendaryMax);
    next.boss.phase = Math.min(had.boss.phase || 1, next.boss.phases);
    next.boss.inits = (had.boss.inits || []).slice(0, Math.max(0, next.boss.turns - 1));
  }
  if (next.nightmare && had.nm) next.nightmare.roots = Math.min(had.nm.roots, next.nightmare.rootsMax);
  // Renown argued down at the table, and Subtractions already paid, survive a trip through here.
  if (next.reverian && had.rv) {
    next.reverian.renown = Math.min(had.rv.renown, next.reverian.renownMax);
    next.reverian.subtracted = [...(had.rv.subtracted || [])];
  }
  // Slots already burned stay burned, the same as resistances and roots.
  if (next.grimm && had.gm) next.grimm.left = Math.min(had.gm.left, next.grimm.total);
  c.boss = next.boss;
  c.nightmare = next.nightmare;
  c.reverian = next.reverian;
  c.grimm = next.grimm;
  push(); draw(); closeDlg();
  toast(`${c.name} — ${[next.boss && "boss", next.nightmare && "nightmare",
                        next.reverian && "reverian", next.grimm && "grimm"]
    .filter(Boolean).join(" · ") || "none of the four — an ordinary monster again"}.`);
}

// ── Splash art ─────────────────────────────────────────────
// Two pictures per character: the one the room sees when their turn comes up, and the one it sees
// instead when they are nearly out. Stored on the CHARACTER rather than on this board, so they are
// uploaded once and are there every session — and out of the sheet's own JSON, so a player's
// autosave never carries them. Downscaled here, as portraits are, because a phone photograph is
// four megabytes of something that will be shown 500px tall.
let SPLASH_FOR = 0;
function openSplash(charId) {
  SPLASH_FOR = charId;
  const p = PARTY.find(x => x.id === charId);
  const bust = Date.now();
  openDlg(`${p?.name || "Splash art"} — the room's screen`, `
    <div class="spl-pair">
      ${["normal", "hurt"].map(k => `<div class="spl">
        <b>${k === "normal" ? "Their turn" : "Nearly out"}</b>
        <div class="spl-box">${p?.art?.[k]
          ? `<img src="${API_BASE}api/characters/${charId}/art/${k}?t=${bust}" alt="">`
          : `<span>nothing yet</span>`}</div>
        <label class="mini" style="cursor:pointer">Choose…
          <input type="file" accept="image/*" hidden onchange="uploadSplash('${k}', this)"></label>
        ${p?.art?.[k] ? `<button class="mini warn" onclick="clearSplash('${k}')">Clear</button>` : ""}
      </div>`).join("")}
    </div>
    <p class="note">The second one is used from a tenth of their maximum hit points downwards. With
      no splash uploaded the room falls back to the full painting behind their plate, so a character
      with a plate already has something. Light novel, anime, Persona — whatever you paint them as.</p>`);
}
async function uploadSplash(kind, input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  toast("Reading the picture…");
  let data;
  try { data = await shrink(file, ART_SIDE); } catch { return toast("That file is not a picture this browser can read."); }
  try { await api("PUT", `api/characters/${SPLASH_FOR}/art`, { [kind]: data }); }
  catch (err) { return toast(err.message); }
  await pull();
  openSplash(SPLASH_FOR);
  toast("Saved — it comes up when their turn does.");
}
async function clearSplash(kind) {
  try { await api("PUT", `api/characters/${SPLASH_FOR}/art`, { [kind]: "" }); }
  catch (err) { return toast(err.message); }
  await pull();
  openSplash(SPLASH_FOR);
}
// Longest side to `side` pixels, aspect kept — a splash is a portrait of a person, not a square.
//
// A cut-out keeps its cut. This used to re-encode everything as JPEG, which has no alpha, so a
// painting with its background removed arrived as that same figure on a hard black rectangle —
// close enough to pass on the room's dark panel, and wrong the moment the feather or the pool of
// light fell across it. Now a picture that HAS transparency is sent in a format that can carry it
// and only a picture that doesn't is flattened, where JPEG is the smaller file and loses nothing.
const ART_BUDGET = 880_000;      // under the server's 900k, counted on the data URL like it counts

// The panel the splash fills is about 1030 tall on a 1080p television, so anything under that is
// being stretched back up to meet it. 900 was costing roughly a seventh of the height in sharpness
// on exactly the screen this was built for.
const ART_SIDE = 1200;

function hasAlpha(ctx, w, h) {
  let px;
  try { px = ctx.getImageData(0, 0, w, h).data; } catch { return true; }  // unreadable — assume it does
  for (let i = 3; i < px.length; i += 4 * 4) if (px[i] < 255) return true;
  return false;
}

// Best quality that still fits the budget, or nothing if even the lowest does not.
function encodeWithin(canvas, type) {
  for (const q of [0.9, 0.8, 0.7, 0.6]) {
    const url = canvas.toDataURL(type, q);
    if (url.length <= ART_BUDGET) return url;
  }
  return null;
}

function shrink(file, side) {
  return new Promise((ok, no) => {
    const fr = new FileReader();
    fr.onerror = no;
    fr.onload = () => {
      const img = new Image();
      img.onerror = no;
      img.onload = () => {
        const s = Math.min(1, side / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0, c.width, c.height);

        // WebP carries alpha at a fraction of PNG's size. A browser that cannot encode it hands
        // back a PNG instead, which carries alpha too — so either answer is one we can use. A flat
        // picture goes to JPEG, which is smaller still and throws away nothing it had.
        const type = hasAlpha(ctx, c.width, c.height) ? "image/webp" : "image/jpeg";

        const fits = encodeWithin(c, type);
        if (fits) return ok(fits);

        // Still too heavy even at the lowest quality — give up resolution rather than the cut-out.
        const half = document.createElement("canvas");
        half.width = Math.max(1, Math.round(c.width / 2));
        half.height = Math.max(1, Math.round(c.height / 2));
        half.getContext("2d").drawImage(c, 0, 0, half.width, half.height);
        ok(encodeWithin(half, type) || half.toDataURL("image/jpeg", 0.6));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

// ═══════════════════════════════════════════════════════════
//  CONDITIONS
// ═══════════════════════════════════════════════════════════
// The picker was eighteen names. A condition DOES something, though, and what it does is the thing
// a fight forgets — that a Restrained monster's Dexterity saves are at disadvantage, that the one
// that is Ablaze takes damage at the top of its turn, that Banished gets a save at the end of each.
// So a condition carries its TEETH, in the character sheet's own effect vocabulary, and comes out of
// a library the same way a monster does: eighty-five of them seeded from the campaign's own
// catalogue, editable, searchable, and added to with one the DM writes for tonight.
//
// The vocabulary is the engine's (`rules.MOD_TARGET_IDS`, served at /api/mod-targets) and not a
// second list typed in here, because that is what lets a condition applied to a PLAYER become real
// rows on their sheet rather than a word the DM has to remember to enforce.
let CONDSEED = 0;                  // how many the campaign's own catalogue holds
let CONDQ = "";                    // the search box in the dialog
let COND_ON = "";                  // which row the dialog is open for
let CED = null;                    // the entry being written; null means the picker is showing
let MODT = [];                     // every target an effect may point at — the engine's own list
let DTYPES = [];                   // and every damage type, for a tick

async function pullConds() {
  try {
    const d = await api("GET", "api/initiative/conditions");
    CONDS = d.conditions || [];
    CONDSEED = d.seed || CONDSEED;
  } catch (err) { return toast(err.message); }
  // The order is redrawn too, not just the dialog: a PC's conditions arrive from their sheet as
  // names, so the chip reads its teeth off the library — and until the library lands those chips
  // say nothing at all. This is the moment they can.
  if (S) draw();
  if (el("cndList")) drawCondList();
}

// Fetched once, beside the library: the one list an effect can be APPLIED from has to be the one
// list it can be OFFERED from, or the board writes a target the sheet has no row for.
async function pullTargets() {
  try {
    const d = await api("GET", "api/mod-targets");
    MODT = d.targets || [];
    DTYPES = d.damageTypes || [];
  } catch { /* the editor falls back to a plain box */ }
}

const condByName = name => CONDS.find(c => c.name === name);

// What the conditions on a row are doing to one of the two numbers the board holds — AC, and the
// save DC. The server works out the same sum for the room's screen; this is the DM's own view of it.
// Only a MONSTER's: see the note where it is called.
const condMod = (r, target) => (r.conditions || []).reduce((n, c) => {
  const src = (c.effects || []).length ? c : (condByName(c.name) || c);
  return n + (src.effects || []).reduce((s, e) =>
    s + (e.kind === "modifier" && e.target === target ? e.amount : 0), 0);
}, 0);

// ── Saying what one does, in as little room as possible ────
// A chip in the conditions column is about eleven characters wide, so the teeth are notation and the
// prose is on the tooltip: "−2 AC · dis DEX save", never a sentence.
const TSHORT_FIXED = { ac: "AC", speed: "Speed", initiative: "Init", maxHp: "Max HP",
                       attack: "ATK", damage: "DMG", spellAttack: "Spell ATK",
                       spellDamage: "Spell DMG", saveDc: "Save DC", crit: "Crit" };
function tShort(v) {
  const [kind, id] = String(v || "").split(":");
  if (kind === "ability") return (id || "").toUpperCase();
  if (kind === "save") return id === "all" ? "saves" : `${(id || "").toUpperCase()} save`;
  if (kind === "check") return "checks";
  if (kind === "skill") return id === "all" ? "skills"
    : (MODT.find(t => t.value === v)?.label || id);
  return TSHORT_FIXED[kind] || kind;
}
const WHEN_SHORT = { start: "start of turn", end: "end of turn",
                     startOfTurn: "start of turn", endOfTurn: "end of turn" };

function condSays(c) {
  const bits = (c.effects || []).map(e => e.kind === "modifier"
    ? `${sign(e.amount)} ${tShort(e.target)}`
    : `${e.kind === "advantage" ? "adv" : "dis"} ${tShort(e.target)}`);
  if (c.tick) bits.push(`${[c.tick.dice, c.tick.dtype].filter(Boolean).join(" ") || "damage"} at the ${WHEN_SHORT[c.tick.when] || "start of turn"}`);
  if (c.save) bits.push(`${[c.save.ability && c.save.ability.toUpperCase(), c.save.dc || ""].filter(Boolean).join(" ") || "a"} save at the ${WHEN_SHORT[c.save.when] || "end of turn"}`);
  return bits.join(" · ");
}

// ── The chip on the row ────────────────────────────────────
// `<i>` is the rounds it has left; `<u>` is a tick's dice, because "burns for 2d6" is the one thing
// about a condition a DM must not have to hover to find out. The left edge is lit when it carries
// anything at all, so a glance down the column separates the states that bite from the ones that
// are only true.
function condChip(rowId, c) {
  const def = condByName(c.name);
  // A PC's conditions arrive from their SHEET, which keeps names and nothing else — so the teeth
  // are read off the library entry for them. A monster's are on the row, copied when it was
  // applied, and those are the ones that count: an edited library entry must not change a fight.
  const own = (c.effects || []).length || c.tick || c.save;
  const src = own ? c : (def || c);
  const teeth = condSays(src);
  const title = [c.name, teeth,
                 c.rounds ? `${c.rounds} round${c.rounds > 1 ? "s" : ""} left`
                   : (def?.dur ? `lasts ${def.dur}` : ""),
                 def?.text || "", "Click to clear it."].filter(Boolean).join(" · ");
  return `<button class="chip ${def && def.kind !== "std" ? "camp" : ""} ${teeth ? "teeth" : ""}"
    onclick="liftCondition('${rowId}','${escQ(c.name)}')" title="${escQ(title)}">
    ${esc(c.name)}${c.rounds ? `<i>${c.rounds}</i>` : ""}${
      src.tick?.dice ? `<u>${esc(src.tick.dice)}</u>` : ""}</button>`;
}

// ── The dialog ─────────────────────────────────────────────
// The search box and the rounds box are built ONCE, when the dialog opens, and the list under them
// is repainted on every keystroke — a field redrawn under the cursor is a field that loses what is
// being typed into it, which is the same lesson the Enemy Library's search box taught.
function openConditions(id) {
  const r = resolve().find(x => x.id === id); if (!r) return;
  COND_ON = id; CED = null; CONDQ = "";
  openDlg(`${r.name} — conditions`, `
    <div class="cnd-top">
      <input class="search cnd-q" id="cndQ" oninput="condSearch(this.value)" autocomplete="off"
             spellcheck="false" placeholder="Search — prone, ablaze, fire, save">
      ${r.kind === "npc" ? `<label class="cnd-r" title="Rounds, instead of the condition's own">
        <input id="cndRounds" inputmode="numeric" placeholder="rds" aria-label="How many rounds"></label>` : ""}
    </div>
    <div id="cndNow"></div>
    <div class="cnd-list" id="cndList"></div>
    <footer class="cnd-ft" id="cndFt"></footer>`);
  drawCondList();
  if (!CONDS.length) pullConds();
  if (!MODT.length) pullTargets();
}
function condSearch(v) { CONDQ = v; drawCondList(); }

// Everything about an entry is one piece of text, so the box answers every way a DM reaches for a
// state: by name, by what it does ("dis", "fire"), by how long it runs. Every word has to hit.
const condHay = c => [c.name, c.kind === "std" ? "standard 5e" : "homebrew cognition",
                      c.dur, condSays(c), c.text].filter(Boolean).join(" ").toLowerCase();
function condHits() {
  const words = CONDQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return CONDS;
  return CONDS.filter(c => { const h = condHay(c); return words.every(w => h.includes(w)); });
}

function drawCondList() {
  if (!el("cndList")) return;
  const r = resolve().find(x => x.id === COND_ON);
  if (!r) return;
  const on = r.conditions || [];
  const has = new Set(on.map(c => c.name));

  paint("cndNow", on.length
    ? `<div class="cnd-on">${on.map(c => condChip(r.id, c)).join("")}</div>`
    : `<p class="note cnd-none">Nothing on ${esc(r.name)} yet.</p>`);

  const hits = condHits();
  paint("cndList", !CONDS.length
    ? `<p class="lib-none">The condition library is empty.${CONDSEED
        ? ` ${CONDSEED} states are waiting in the campaign's own catalogue — bring them in below.` : ""}</p>`
    : !hits.length
    ? `<p class="lib-none">Nothing matches “${esc(CONDQ)}”.</p>`
    : hits.map(c => {
        const teeth = condSays(c);
        return `<div class="cnd-row ${has.has(c.name) ? "ison" : ""}">
          <button class="cnd-pick" onclick="applyCondition('${r.id}',${c.id})"
            title="${escQ(c.text || c.name)}">
            <span class="cnd-txt">
              <b>${esc(c.name)}${c.kind !== "std" ? `<em class="cnd-k">${c.kind === "named" ? "cognition" : "own"}</em>` : ""}</b>
              ${teeth ? `<i>${esc(teeth)}</i>` : ""}
              ${c.dur || c.rounds ? `<s>${esc(c.dur || `${c.rounds} rounds`)}</s>` : ""}
            </span>
          </button>
          <button class="mini cnd-ed" onclick="openCondEditor(${c.id})" title="Edit ${escQ(c.name)}">✎</button>
        </div>`;
      }).join(""));

  paint("cndFt", `
    <button class="mini" onclick="openCondEditor(0)">+ Write one</button>
    ${CONDS.length < CONDSEED ? `<button class="mini" onclick="importConds()"
        title="Put back any of the campaign's own ${CONDSEED} states that are missing. Nothing already here is touched.">
        Restore the catalogue</button>` : ""}
    <span class="lib-count">${CONDS.length
      ? (hits.length === CONDS.length ? `${CONDS.length} states` : `${hits.length} of ${CONDS.length}`)
      : ""}</span>
    ${r.kind === "pc" ? `<p class="note">A condition on a player writes its name to their sheet, and
      anything it does to a number lands there as a real effect — their own AC and saves move on
      their screen, with the condition named in the breakdown. The tick damage and the save to shake
      it off stay yours to call.</p>` : ""}`);
}

// ── Putting one on ─────────────────────────────────────────
function condFromDef(def, roundsOverride) {
  const over = parseInt(roundsOverride, 10);
  return {
    name: def.name,
    rounds: Number.isFinite(over) && over > 0 ? over : (def.rounds ?? null),
    defId: def.id || 0,
    // COPIED, not pointed at: the fight has to go on meaning what it meant after the library entry
    // is edited, exactly as a library creature's numbers are copied onto its row.
    effects: (def.effects || []).map(e => ({ ...e })),
    tick: def.tick ? { ...def.tick } : null,
    save: def.save ? { ...def.save } : null,
  };
}

async function applyCondition(rowId, defId) {
  const def = CONDS.find(x => x.id === defId); if (!def) return;
  applyCond(rowId, condFromDef(def, el("cndRounds")?.value));
}

async function applyCond(rowId, cond) {
  const c = find(rowId);
  const r = resolve().find(x => x.id === rowId);
  if (!c || !r) return;

  if (c.kind === "pc") {
    // A player's conditions live on their SHEET — the name through the vitals route the board
    // already writes with, and the teeth as effect rows down the same rail another player's seal
    // grants. Two requests, because each owns its own half and the second is skipped when the
    // condition does nothing to a number.
    const list = (r.conditions || []).filter(x => x.name !== cond.name).map(x => ({ name: x.name }));
    list.push({ name: cond.name });
    const teeth = (cond.effects || []).length;
    try {
      await api("PUT", `api/characters/${c.charId}/vitals`, { vitals: { conditions: list } });
      if (teeth) await api("POST", "api/initiative/conditions/apply", { charId: c.charId, cond });
    } catch (err) { return toast(err.message); }
    await pull(); drawCondList();
    return toast(teeth
      ? `${cond.name} is on ${r.name} — ${teeth} effect${teeth > 1 ? "s" : ""} landed on their sheet.`
      : `${cond.name} is on ${r.name}.`);
  }

  // Applied twice is applied once: a condition does not stack with itself, so a second Prone only
  // replaces the first one's duration.
  const again = (c.conditions || []).some(x => x.name === cond.name);
  c.conditions = (c.conditions || []).filter(x => x.name !== cond.name);
  if (c.conditions.length >= 12) return toast("That is as many conditions as one row holds.");
  c.conditions.push(cond);
  push(); draw(); drawCondList();
  toast(`${cond.name} on ${r.name}${cond.rounds ? ` for ${cond.rounds} round${cond.rounds > 1 ? "s" : ""}` : ""}${
    again ? " — its clock starts again" : ""}.`);
}

async function liftCondition(rowId, name) {
  const c = find(rowId);
  const r = resolve().find(x => x.id === rowId);
  if (!c || !r) return;
  if (c.kind === "pc") {
    const list = (r.conditions || []).filter(x => x.name !== name).map(x => ({ name: x.name }));
    try {
      await api("PUT", `api/characters/${c.charId}/vitals`, { vitals: { conditions: list } });
      // Always, even when the board does not think it granted anything: the rows are found by a
      // group derived from the name, so this is also how a condition applied before a reload lifts.
      await api("POST", "api/initiative/conditions/lift", { charId: c.charId, name });
    } catch (err) { return toast(err.message); }
    await pull(); drawCondList();
    return;
  }
  c.conditions = (c.conditions || []).filter(x => x.name !== name);
  push(); draw(); drawCondList();
}

// ── Writing one ────────────────────────────────────────────
// The same shape the library stores, with one row per effect. The draft lives in `CED` rather than
// in the DOM, so adding a sixth effect does not throw away the five already typed — the fields are
// read back into it before every redraw, which is how the add form's own switches work.
function openCondEditor(id) {
  const c = id ? CONDS.find(x => x.id === id) : null;
  if (id && !c) return;
  CED = c
    ? { id: c.id, name: c.name, kind: c.kind, text: c.text || "", dur: c.dur || "",
        rounds: c.rounds, effects: (c.effects || []).map(e => ({ ...e })),
        tick: c.tick ? { ...c.tick } : null, save: c.save ? { ...c.save } : null }
    : { id: 0, name: "", kind: "custom", text: "", dur: "", rounds: null,
        effects: [], tick: null, save: null };
  if (!MODT.length) pullTargets().then(drawCondEditor);
  drawCondEditor();
}

function cedRead() {
  if (!CED || !el("cedName")) return;
  CED.name = el("cedName").value;
  CED.text = el("cedText").value;
  CED.dur = el("cedDur").value;
  const r = parseInt(el("cedRounds").value, 10);
  CED.rounds = Number.isFinite(r) && r > 0 ? r : null;
  CED.effects = CED.effects.map((e, i) => ({
    kind: el(`cedK${i}`)?.value || e.kind,
    target: el(`cedT${i}`)?.value || e.target,
    amount: parseInt(el(`cedA${i}`)?.value, 10) || 0,
  }));
  if (CED.tick) CED.tick = { dice: el("cedTickD")?.value || "", dtype: el("cedTickT")?.value || "",
                             when: el("cedTickW")?.value || "start" };
  if (CED.save) CED.save = { ability: el("cedSaveA")?.value || "",
                             dc: parseInt(el("cedSaveC")?.value, 10) || 0,
                             when: el("cedSaveW")?.value || "endOfTurn" };
}
const cedDraw = () => { cedRead(); drawCondEditor(); };
function cedAddEffect() { cedRead(); CED.effects.push({ kind: "disadvantage", target: "attack", amount: 0 }); drawCondEditor(); }
function cedDropEffect(i) { cedRead(); CED.effects.splice(i, 1); drawCondEditor(); }
function cedFlip(what) {
  cedRead();
  CED[what] = CED[what] ? null
    : what === "tick" ? { dice: "", dtype: "fire", when: "start" }
    : { ability: "", dc: 0, when: "endOfTurn" };
  drawCondEditor();
}

const ABIL = [["", "whichever it is"], ["str", "STR"], ["dex", "DEX"], ["con", "CON"],
              ["int", "INT"], ["wis", "WIS"], ["cha", "CHA"], ["dream", "Dream"]];

function drawCondEditor() {
  if (!CED) return;
  const row = resolve().find(x => x.id === COND_ON);
  const pick = (id, list, now, attrs = "") =>
    `<select class="search" id="${id}" ${attrs}>${list.map(([v, l]) =>
      `<option value="${escQ(v)}" ${v === now ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  const targetPick = (id, now) => pick(id,
    (MODT.length ? MODT : [{ value: "attack", label: "Attack rolls" }]).map(t => [t.value, t.label]), now);

  openDlg(CED.id ? `${CED.name} — the rule` : "Write a condition", `
    <div class="ced">
      <div class="line"><b>Name</b>
        <input class="search" id="cedName" value="${escQ(CED.name)}" placeholder="Ablaze"></div>
      <div class="line"><b>What it does</b>
        <textarea class="search ced-txt" id="cedText" rows="3"
          placeholder="The rules, in words. This is what the chip's tooltip says.">${esc(CED.text)}</textarea></div>
      <div class="line"><b>Lasts</b>
        <input class="search" id="cedDur" value="${escQ(CED.dur)}" placeholder="1 minute" style="flex:1">
        <input class="search" id="cedRounds" value="${CED.rounds ?? ""}" inputmode="numeric"
               placeholder="rds" style="width:70px" aria-label="Rounds">
        <span>the words are read at the table; the number is what the board counts down</span></div>

      <div class="ced-h">What it does to a number
        <button class="mini" onclick="cedAddEffect()">+ Add</button></div>
      ${CED.effects.length ? CED.effects.map((e, i) => `
        <div class="ced-eff">
          ${pick(`cedK${i}`, [["disadvantage", "disadvantage on"], ["advantage", "advantage on"],
                              ["modifier", "a bonus to"]], e.kind, `onchange="cedDraw()"`)}
          ${targetPick(`cedT${i}`, e.target)}
          <input class="search ced-amt" id="cedA${i}" value="${e.kind === "modifier" ? (e.amount ?? "") : ""}"
            inputmode="numeric" placeholder="±" aria-label="How much"
            ${e.kind === "modifier" ? "" : "disabled title=\"Advantage has no amount — the second d20 is the amount.\""}>
          <button class="mini" onclick="cedDropEffect(${i})" title="Take this one out">✕</button>
        </div>`).join("")
        : `<p class="note">Nothing — which is most of them. Prone is a word and a tooltip, and that is
             the whole of it. Add a row only for what moves a number: <b>−2 AC</b>, <b>disadvantage on
             Dexterity saves</b>. A player's sheet applies these for real.</p>`}

      <div class="ced-h">Damage each turn
        <button class="mini ${CED.tick ? "on" : ""}" onclick="cedFlip('tick')">${CED.tick ? "On" : "Off"}</button></div>
      ${CED.tick ? `<div class="ced-eff">
        <input class="search ced-amt" id="cedTickD" value="${escQ(CED.tick.dice)}" placeholder="1d6"
          aria-label="Dice" title="Leave it empty when the effect that applied it says how much">
        ${pick("cedTickT", [["", "damage"], ...DTYPES.map(d => [d.id, d.name])], CED.tick.dtype)}
        ${pick("cedTickW", [["start", "at the start of its turn"], ["end", "at the end of its turn"]], CED.tick.when)}
      </div>` : ""}

      <div class="ced-h">A save to shake it off
        <button class="mini ${CED.save ? "on" : ""}" onclick="cedFlip('save')">${CED.save ? "On" : "Off"}</button></div>
      ${CED.save ? `<div class="ced-eff">
        ${pick("cedSaveA", ABIL, CED.save.ability)}
        <input class="search ced-amt" id="cedSaveC" value="${CED.save.dc || ""}" inputmode="numeric"
          placeholder="DC" aria-label="DC" title="Leave it empty for the Cognition's own DC">
        ${pick("cedSaveW", [["endOfTurn", "at the end of its turn"], ["startOfTurn", "at the start of its turn"]], CED.save.when)}
      </div>` : ""}

      <div class="ced-ft">
        <button class="mini on" onclick="saveCondEntry()">${CED.id ? "Save" : "Keep it in the library"}</button>
        ${row ? `<button class="mini" onclick="saveCondEntry(true)"
          title="Put it on ${escQ(row.name)} without keeping it">Just use it once</button>` : ""}
        <span class="sp"></span>
        ${CED.id ? `<button class="mini" onclick="deleteCondEntry()">Delete</button>` : ""}
        <button class="mini" onclick="openConditions('${COND_ON}')">Back</button>
      </div>
    </div>`);
}

async function saveCondEntry(onceOnly) {
  cedRead();
  const name = (CED.name || "").trim();
  if (!name) return toast("It wants a name.");
  if (onceOnly) {
    // Never written to the library: a state invented for one monster in one fight, which is a thing
    // that happens far more often than a state worth keeping.
    const cond = condFromDef({ ...CED, id: 0, name }, el("cndRounds")?.value);
    const rowId = COND_ON;
    openConditions(rowId);
    return applyCond(rowId, cond);
  }
  try {
    await api("POST", "api/initiative/conditions", { ...CED, name });
  } catch (err) { return toast(err.message); }
  await pullConds();
  openConditions(COND_ON);
  toast(`${name} is in the library.`);
}

async function deleteCondEntry() {
  if (!CED?.id) return;
  const was = CED.name;
  // Conditions already on the board keep working: the row carries its own copy of what it does, so
  // deleting the entry takes it out of the picker and changes nothing about tonight's fight.
  if (!confirm(`Take ${was} out of the library? Anything carrying it keeps it.`)) return;
  try { await api("DELETE", `api/initiative/conditions/${CED.id}`); }
  catch (err) { return toast(err.message); }
  await pullConds();
  openConditions(COND_ON);
  toast(`${was} is out of the library.`);
}

async function importConds() {
  try {
    const d = await api("POST", "api/initiative/conditions/import");
    CONDS = d.conditions || CONDS;
    toast(d.added ? `${d.added} put back.` : "Nothing was missing.");
  } catch (err) { return toast(err.message); }
  drawCondList();
}

// ── What the room's screen shows ───────────────────────────
function openRoomSettings() {
  const sh = S.show;
  const flag = (key, label, why) => `<div class="line"><b>${label}</b><span>${why}</span>
    <button class="mini ${sh[key] ? "on" : ""}" onclick="toggleShow('${key}')">${sh[key] ? "Shown" : "Hidden"}</button></div>`;
  openDlg("The room's screen", `
    ${flag("portraits", "Faces", "a picture per row")}
    ${flag("ac", "Armour Class", "the master switch — monsters are revealed one at a time")}
    ${flag("conditions", "Conditions", "who is frightened, who is prone")}
    ${flag("counters", "Counters", "the master switch — a gauge is revealed one counter at a time")}
    ${flag("splash", "Splash art", "whose turn it is, in the corner")}
    ${flag("splashNpc", "Monster splash art", "enemies get theirs too")}
    ${flag("stats", "Their numbers", "scores, hit points and slots beside the splash")}
    <div class="line"><b>Monster hit points</b>
      ${["words", "numbers", "none"].map(v => `<button class="mini ${sh.hp === v ? "on" : ""}"
        onclick="setShowHp('${v}')">${v === "words" ? "In words" : v === "numbers" ? "Numbers" : "Nothing"}</button>`).join("")}</div>
    <p class="note">In words is Unhurt · Grazed · Hurt · Bloodied · Reeling · Down. A number on the
      wall tells the table how many rounds are left in the boss, which is yours to say, not the
      tool's to leak. The party is always shown their own numbers — those are on their sheets.</p>
    <p class="note">A monster's <b>AC</b> and <b>save DC</b> are revealed one creature at a time:
      click the little AC or DC label under the number on its row. AC starts revealed, a DC starts
      hidden. Turning Armour Class off above hides every monster's at once whatever their rows say.</p>
    <p class="note">A <b>counter</b> works the same way and starts yours: open <i>Keep count…</i> on
      the row and press <b>Yours</b> to put that one on the wall. A revealed counter is the gauge the
      party is chasing — it sits under the creature's name and goes brass when it fills. The switch
      above takes every one of them back off at a stroke.</p>
    <div class="line" style="margin-top:12px"><b>Drive the table's clock</b>
      <span>write the round onto every sheet</span>
      <button class="mini ${S.clock !== false ? "on" : ""}" onclick="toggleClock()">
        ${S.clock !== false ? "On" : "Off"}</button></div>
    <p class="note">With this on, pressing Next into a new round tells every character sheet at the
      table, and each one expires its own timed effects — a three-round blessing, a borrowed
      resistance, an extra Bonus Action somebody handed out.</p>`);
}
function toggleShow(key) { S.show[key] = !S.show[key]; push(); openRoomSettings(); }
function setShowHp(v) { S.show.hp = v; push(); openRoomSettings(); }
function toggleClock() { S.clock = S.clock === false; push(); openRoomSettings(); }

// ── Lineups kept for later ─────────────────────────────────
// A pane now rather than a dialog: it is one of the four ways a fight gets filled, so it sits
// beside the other three instead of behind a button inside one of them.
function openLineups() { setTab("lineups"); }

function drawLineupsPane() {
  const monsters = S.combatants.filter(c => c.kind === "npc").length;
  paint("paneLineups", `
    <div class="side-list">${SAVED.length
      ? SAVED.map(e => `<div class="lib-row">
          <button class="lib-pick" onclick="loadLineup(${e.id})"
            title="Put ${escQ(e.name)} on the board, at full hit points">
            <span class="lib-face"><i>⚔</i></span>
            <span class="lib-txt"><b>${esc(e.name)}</b><i>a saved fight</i></span>
          </button>
          <button class="mini lib-ed warn" onclick="deleteLineup(${e.id})"
            title="Delete ${escQ(e.name)}">✕</button>
        </div>`).join("")
      : `<p class="side-none">Nothing saved yet. A lineup is a whole fight kept for later — the
         monsters only, because the party is whoever is at the table that night.</p>`}</div>
    <footer class="lib-ft">
      <input class="search" id="lineName" placeholder="The Gate ambush" style="flex:1;min-width:0">
      <button class="mini go" onclick="saveLineup()" ${monsters ? "" : "disabled"}
        title="${monsters ? `Keep the ${monsters} monster${monsters > 1 ? "s" : ""} on the board as a lineup`
                          : "There are no monsters on the board to keep"}">Save the board</button>
    </footer>`);
}
async function saveLineup() {
  const name = el("lineName").value.trim();
  const combatants = S.combatants.filter(c => c.kind === "npc")
    .map(c => ({ ...c, hp: c.hpMax, conditions: [], init: null, down: false,
                 turn: { action: 0, bonus: 0, move: 0, reaction: 0 } }));
  if (!name) return toast("Give the lineup a name.");
  if (!combatants.length) return toast("There are no monsters on the board.");
  try { await api("POST", "api/initiative/encounters", { name, combatants }); }
  catch (err) { return toast(err.message); }
  await pull(); drawSide(); toast(`Saved as “${name}”.`);
}
async function loadLineup(id) {
  let got;
  try { got = await api("GET", `api/initiative/encounters/${id}`); } catch (err) { return toast(err.message); }
  for (const c of got.combatants) S.combatants.push({ ...c, id: newId(), hp: c.hpMax, init: null });
  push(); draw();
  toast(`${got.name} — ${got.combatants.length} added.`);
}
async function deleteLineup(id) {
  const e = SAVED.find(x => x.id === id);
  if (!confirm(`Delete the lineup “${e?.name || "this one"}”? The board is not touched.`)) return;
  try { await api("DELETE", `api/initiative/encounters/${id}`); } catch (err) { return toast(err.message); }
  await pull(); drawSide();
}

// ═══════════════════════════════════════════════════════════
//  THE ENEMY LIBRARY
// ═══════════════════════════════════════════════════════════
// One creature per entry, kept to be used again. A lineup above is a whole fight as the board held
// it; this is the Glassling itself, and four of them walk into any fight from the drawer.
//
// It is fetched ONCE when the page opens, and again after it has changed — never on the poll. Sixty
// creatures with a portrait each is about a megabyte, and a megabyte down the wire fifteen times a
// minute, for a list that changes once a month, is how a board starts stuttering mid-fight.
//
// What an entry holds is what a row on the board holds. Not the stat block: that stays in the vault
// where it is written, and a copy of it in here would be the copy that goes stale.
let LIB = [];                      // the whole library, as the server holds it
let LIBSEED = { count: 0, builtAt: "" };   // what is waiting in the vault's own stat blocks
let LIBQ = "";                     // the search box
let LIB_FOR = 0;                   // the entry open in the editor — 0 is a new one
let LIBPIC = null;                 // a picture chosen in the editor; null means "leave it alone"

async function pullLib() {
  try {
    const d = await api("GET", "api/initiative/library");
    LIB = d.library || [];
    LIBSEED = d.seed || LIBSEED;
  } catch (err) { return toast(err.message); }
  drawSide();                       // the list, and the count on its tab
}

// ── Finding one ────────────────────────────────────────────
// Everything about an entry is searched as one piece of text, so the one box answers every way a DM
// reaches for a monster: by name, by the set it came from ("roses"), by what it is ("boss",
// "nightling"), by what it is made of ("vanity"), or by its Challenge ("cr 13"). Every word has to
// hit, which is what makes "roses 13" narrow rather than widen.
const libHay = e => [
  e.name, e.tag, e.cr && `cr ${e.cr}`,
  e.mon.nightmare?.grade, ...(e.mon.nightmare?.emotions || []),
  e.mon.nightmare ? "nightmare" : "", e.mon.boss ? "boss legendary" : "",
].filter(Boolean).join(" ").toLowerCase();

function libHits() {
  const words = LIBQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return LIB;
  return LIB.filter(e => { const h = libHay(e); return words.every(w => h.includes(w)); });
}

function libSearch(v) { LIBQ = v; drawLib(); }

function drawLib() {
  const hits = libHits();
  paint("libList", !LIB.length
    ? `<p class="lib-none">Nothing in the library yet.${LIBSEED.count
        ? ` ${LIBSEED.count} creatures are waiting in the vault's own stat blocks — bring them in below.`
        : ""}</p>`
    : !hits.length
    ? `<p class="lib-none">Nothing matches “${esc(LIBQ)}”.</p>`
    : hits.map(e => {
        const m = e.mon;
        // The same line the board's own rows carry under a name, in the same order: what it is,
        // then its Challenge, then the set it belongs to, then what it is rooted in.
        const sub = [m.reverian ? `${m.reverian.shadow ? "Shadow " : ""}Reverian R·${m.reverian.renownMax}` : "",
                     m.grimm ? `${m.grimm.name || "Grimm"} ${m.grimm.total}` : "",
                     m.nightmare?.grade || (m.boss ? "boss" : ""), e.cr && `CR ${e.cr}`, e.tag,
                     ...(m.nightmare?.emotions || [])].filter(Boolean).join(" · ");
        return `<div class="lib-row">
          <button class="lib-pick" onclick="libAdd(${e.id})"
            title="Add ${escQ(e.name)} to the fight — the × box says how many">
            <span class="lib-face">${m.img
              ? `<img src="${escQ(imgSrc(m.img))}" alt="">` : "<i>✦</i>"}${
              // A corner mark when it has a painting for the room, so the ones still to do are
              // findable at a glance across sixty entries.
              e.art?.normal || e.art?.hurt ? `<b class="lib-art" title="Has splash art"></b>` : ""}</span>
            <span class="lib-txt">
              <b>${esc(e.name)}</b>
              <i>${m.hpMax || "—"} hp · ${m.ac ?? "—"} ac · ${m.dc ?? "—"} dc · ${sign(m.initMod || 0)}</i>
              ${sub ? `<s>${esc(sub)}</s>` : ""}
            </span>
          </button>
          <button class="mini lib-ed" onclick="openLibEditor(${e.id})"
            title="Edit ${escQ(e.name)}">✎</button>
        </div>`;
      }).join(""));

  paint("libFt", `
    <button class="mini" onclick="openLibEditor(0)">+ New</button>
    ${LIBSEED.count ? `<button class="mini" onclick="importLib()"
        title="Bring in any creature from the vault's stat blocks that is not here yet — ${LIBSEED.count
          } were read${LIBSEED.builtAt ? ` on ${LIBSEED.builtAt}` : ""}. Nothing already here is touched.">
        Import from the vault</button>` : ""}
    <span class="lib-count">${LIB.length
      ? (hits.length === LIB.length ? `${LIB.length} kept` : `${hits.length} of ${LIB.length}`)
      : ""}</span>`);
}

// ── Putting one on the board ───────────────────────────────
function libAdd(id) {
  const e = LIB.find(x => x.id === id); if (!e) return;
  const n = Math.max(1, Math.min(24, parseInt(el("libN")?.value, 10) || 1));
  if (S.combatants.length + n > 60) return toast("That is as many as one board holds.");
  // Numbered on from whatever is already there: a second pair of Glasslings is 3 and 4, not another
  // 1 and 2 the DM then cannot tell apart when one of them starts bleeding.
  const base = e.name;
  const used = S.combatants.filter(c => String(c.name || "").replace(/\s+\d+$/, "") === base);
  const from = used.length
    ? Math.max(...used.map(c => parseInt(String(c.name).match(/\s+(\d+)$/)?.[1] || "1", 10)))
    : 0;
  for (let i = 0; i < n; i++) {
    // A deep copy per creature, or four of them would share one pool of resistances and one set of
    // counters — the second Glassling losing a root because the first one did.
    const copy = JSON.parse(JSON.stringify(e.mon));
    S.combatants.push({
      ...copy, id: newId(),
      // Which library creature this is a copy of — how the room finds its splash art. All four
      // Glasslings point at the one entry, so the painting is uploaded once.
      libId: e.id,
      name: n > 1 || used.length ? `${base} ${from + i + 1}` : base,
      hp: copy.hpMax, tempHp: 0, init: null, conditions: [], down: false, hidden: false,
      turn: { action: 0, bonus: 0, move: 0, reaction: 0 },
    });
  }
  push(); draw();
  toast(n > 1 ? `${n} × ${base} added` : `${base} added`);
}

// ── Editing one ────────────────────────────────────────────
// The same five boxes and the same two switches as the add form, because an entry IS a monster — it
// just has not walked in yet. Plus the two the library needs to find it again: the set it belongs to
// and its Challenge, neither of which is ever copied onto the board.
function openLibEditor(id) {
  LIB_FOR = id;
  LIBPIC = null;
  const e = id ? LIB.find(x => x.id === id) : null;
  if (id && !e) return;
  loadOptions("l", e?.mon);
  openDlg(e ? `${e.name} — library entry` : "New enemy", "");
  drawLibEditor(true);
}

function drawLibEditor(first) {
  const e = LIB_FOR ? LIB.find(x => x.id === LIB_FOR) : null;
  const m = e?.mon || {};
  // What is in the box wins over what is in the entry: flipping a switch repaints this body, and a
  // half-edited hit point total must not snap back to what the library still says.
  const v = (id, fallback) => {
    const n = el(id);
    return escQ(n ? n.value : (fallback == null ? "" : fallback));
  };
  const pic = LIBPIC === null ? (m.img || "") : LIBPIC;
  el("dlgBody").innerHTML = `
    <div class="ini-form lib-form">
      <label class="ini-pic" title="A face for the room's screen">
        ${pic ? `<img src="${escQ(imgSrc(pic))}" alt="">` : "✛"}
        <input type="file" accept="image/*" onchange="libPicture(this)">
      </label>
      <div class="ini-f w-name"><label for="lName">Name</label>
        <input id="lName" value="${v("lName", e?.name)}" placeholder="Glassling"></div>
      <div class="ini-f w-n"><label for="lHp">HP</label>
        <input id="lHp" value="${v("lHp", m.hpMax)}" inputmode="numeric" placeholder="132"></div>
      <div class="ini-f w-n"><label for="lAc">AC</label>
        <input id="lAc" value="${v("lAc", m.ac)}" inputmode="numeric" placeholder="19"></div>
      <div class="ini-f w-n"><label for="lDc">DC</label>
        <input id="lDc" value="${v("lDc", m.dc)}" inputmode="numeric" placeholder="16"></div>
      <div class="ini-f w-n"><label for="lMod">Init</label>
        <input id="lMod" value="${v("lMod", m.initMod == null ? "" : sign(m.initMod))}"
          inputmode="numeric" placeholder="+5"></div>
      <div class="ini-f w-n"><label for="lCr">CR</label>
        <input id="lCr" value="${v("lCr", e?.cr)}" placeholder="9"></div>
      <div class="ini-f w-name"><label for="lTag">Set it belongs to</label>
        <input id="lTag" value="${v("lTag", e?.tag)}" placeholder="Roses Nightmare"></div>
    </div>
    ${optionBlocks("l")}
    ${LIB_FOR ? `
    <div class="ini-opt open live" style="border-left:0;padding-left:0;margin-left:0">
      <div class="opt-hd" style="cursor:default"><i>▾</i> Splash art</div>
      <div class="opt-body">
        <div class="spl-pair">
          ${["normal", "hurt"].map(k => `<div class="spl">
            <b>${k === "normal" ? "Its turn" : "Bloodied"}</b>
            <div class="spl-box">${e?.art?.[k]
              ? `<img src="${API_BASE}api/initiative/library/${LIB_FOR}/art/${k}?t=${LIBART_BUST}" alt="">`
              : `<span>nothing yet</span>`}</div>
            <label class="mini" style="cursor:pointer">Choose…
              <input type="file" accept="image/*" hidden onchange="uploadLibArt('${k}', this)"></label>
            ${e?.art?.[k] ? `<button class="mini warn" onclick="clearLibArt('${k}')">Clear</button>` : ""}
          </div>`).join("")}
        </div>
        <p class="note">What the room's screen raises when this creature's turn comes up — uploaded
          once here, used by every copy of it in every fight. The second is used from half its hit
          points down, the same point its row starts saying Bloodied. With neither uploaded the room
          frames its small portrait as a bust instead, which is what it did before.</p>
      </div>
    </div>`
    : `<p class="note" style="margin-top:14px">Splash art can be added once this one is saved —
       it hangs on the entry, and the entry does not exist yet.</p>`}
    <div class="line" style="margin-top:14px">
      <b>${LIB_FOR ? "Keep the changes" : "Add it to the library"}</b>
      <button class="mini go" onclick="saveLibEntry()">Save</button>
      ${LIB_FOR ? `<button class="mini warn" onclick="deleteLibEntry(${LIB_FOR})">Delete</button>` : ""}
    </div>
    <p class="note">Kept at full hit points with nothing on it — conditions, a rolled initiative and
      a spent resistance belong to the fight it was in, not to the creature. The stat block itself
      stays in the vault: traits, actions and auras are read there, not here.</p>`;
  // The switches' own fields come from OPT.l, which openLibEditor filled — they need no help here.
  if (first) el("lName")?.focus();
}

// ── A library creature's splash art ────────────────────────
// The same road a character's takes: downscaled in the browser to ART_SIDE, sent once, stored in a
// table of its own and served back as bytes by id — so the board's own save never carries it.
// Against the ENTRY, so all four Glasslings in tonight's fight raise the same painting.
let LIBART_BUST = 0;             // cache-buster, so a replaced picture is actually shown again

async function uploadLibArt(kind, input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file || !LIB_FOR) return;
  toast("Reading the picture…");
  let data;
  try { data = await shrink(file, ART_SIDE); }
  catch { return toast("That file is not a picture this browser can read."); }
  try { await api("PUT", `api/initiative/library/${LIB_FOR}/art`, { [kind]: data }); }
  catch (err) { return toast(err.message); }
  LIBART_BUST = Date.now();
  await pullLib();
  drawLibEditor();
  toast(kind === "normal" ? "Saved — it comes up when its turn does." : "Saved — it takes over once it is bloodied.");
}

async function clearLibArt(kind) {
  if (!LIB_FOR) return;
  try { await api("PUT", `api/initiative/library/${LIB_FOR}/art`, { [kind]: "" }); }
  catch (err) { return toast(err.message); }
  LIBART_BUST = Date.now();
  await pullLib();
  drawLibEditor();
}

// The portrait is a different picture doing a different job: 192px square, for the 40px face on the
// row. Downscaled to a square before it is ever sent, as the add form's and the row's are.
function libPicture(input) {
  const keep = PIC;
  takePicture(input);
  const t = setInterval(() => {
    if (PIC === keep) return;
    clearInterval(t);
    LIBPIC = PIC; PIC = keep;
    drawAdd(); drawLibEditor();
  }, 80);
  setTimeout(() => clearInterval(t), 8000);
}

async function saveLibEntry() {
  const name = el("lName").value.trim();
  if (!name) return toast("Give the enemy a name.");
  const numOr = (id, dflt) => {
    const s = el(id).value.trim();
    if (s === "") return dflt;
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : dflt;
  };
  const e = LIB_FOR ? LIB.find(x => x.id === LIB_FOR) : null;
  const hp = numOr("lHp", 0);
  const opt = readOptions("l");
  const body = {
    name, tag: el("lTag").value.trim(), cr: el("lCr").value.trim(),
    mon: {
      kind: "npc", name,
      img: LIBPIC === null ? (e?.mon.img || "") : LIBPIC,
      hpMax: hp, hp,
      ac: numOr("lAc", null), dc: numOr("lDc", null), initMod: numOr("lMod", 0),
      // Counters and the note are the entry's own and are not on this form — a counter is written
      // where it is used, on the board, and brought back here by "Save to the library".
      counters: e?.mon.counters || [], note: e?.mon.note || "",
      boss: opt.boss, nightmare: opt.nightmare, reverian: opt.reverian, grimm: opt.grimm,
    },
  };
  if (LIB_FOR) body.id = LIB_FOR;
  try { await api("POST", "api/initiative/library", body); } catch (err) { return toast(err.message); }
  await pullLib(); closeDlg();
  toast(`“${name}” saved to the library.`);
}

async function deleteLibEntry(id) {
  const e = LIB.find(x => x.id === id);
  if (!confirm(`Take “${e?.name || "this one"}” out of the library? Anything already on the board stays where it is.`)) return;
  try { await api("DELETE", `api/initiative/library/${id}`); } catch (err) { return toast(err.message); }
  await pullLib(); closeDlg();
}

// Only ADDS. A name already here is left exactly as it is, because by then it is whatever the DM
// edited it into — and the point of an editable library is that his number beats the one a regex
// read out of a markdown file.
async function importLib() {
  let d;
  try { d = await api("POST", "api/initiative/library/import"); } catch (err) { return toast(err.message); }
  LIB = d.library || LIB;
  drawSide();
  toast(d.added
    ? `${d.added} brought in${d.already ? `, ${d.already} already here` : ""}.`
    : "Everything in the vault's stat blocks is already here.");
}

// The way back: a monster the DM typed in during the fight, kept for next time. The board's "3" is
// taken off the name — what goes in is the creature, not the third copy of it.
async function saveRowToLib(id) {
  const c = find(id); if (!c || c.kind !== "npc") return;
  const name = String(c.name).replace(/\s+\d+$/, "");
  const had = LIB.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (had && !confirm(`“${name}” is already in the library. Replace its numbers with these?`)) return;
  try { await api("POST", "api/initiative/library", { name, mon: { ...c, name } }); }
  catch (err) { return toast(err.message); }
  await pullLib(); closeDlg();
  toast(`“${name}” ${had ? "updated in" : "saved to"} the library.`);
}

// ═══════════════════════════════════════════════════════════
//  THE SECOND SCREEN
// ═══════════════════════════════════════════════════════════
// The room is rebuilt WHOLE every four seconds, whether anything moved or not. So nothing here can
// animate because an element is new — it would fire fifteen times a minute at a table that is
// arguing about where to stand. Everything below asks one question first: has the turn actually
// changed since the last time this screen drew? These two are the whole of that memory.
let ROOM_TURN = "";
let ROOM_ROUND = 0;

// Play an animation again on an element that is still the same element. Removing the class and
// adding it back in one breath does nothing at all — the browser coalesces both into one state and
// sees no change — so the layout has to be read in between to force it to settle the first one.
// A row that was just rebuilt by innerHTML needs none of this: it is a new element, and a new
// element's animations always run.
function beat(node, cls = "beat") {
  if (!node) return;
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
}

// A player's minions on the wall (CS-118): a row each, indented under their commander, with a face
// (Juan, 2026-12-01: "another row for each minion with indentation below with picture"). They are
// drawn in the same pass as the commander's own row, so they travel with it round the queue and
// light with it — they are never places in the order. `fitRoom` measures the list's bottom edge, so
// a summoned field tightens the density steps exactly as more combatants would.
// They appear only while their commander's turn is up (Juan, the same day), so the wall never carries
// six Servants through somebody else's turn. What is in each row the server decided.
function roomMinionRows(r, { on, later }) {
  return (r.minions || []).map(m => `
    <li class="sub ${on ? "with" : ""} ${later ? "later" : ""} ${m.hp && m.hp.hp === 0 ? "down" : ""}">
      <div class="r-init" aria-hidden="true">↳</div>
      ${ROOM?.show?.portraits !== false ? `<div class="r-face">${m.img
        ? `<img src="${escQ(imgSrc(m.img))}" alt="">` : `<span>${m.kind === "servant" ? "◈" : "◉"}</span>`}</div>` : ""}
      <div class="r-id">
        <b>${esc(m.name)}</b>
        <span>${esc([m.elite ? "Elite" : "", m.kind === "servant" ? "Servant" : "minion",
          m.form ? `${m.form} form` : ""].filter(Boolean).join(" · "))} of ${esc(r.name)}</span>
        ${m.conditions?.length ? `<span class="cons">${m.conditions.map(esc).join(" · ")}</span>` : ""}
      </div>
      <div class="r-hp">
        ${m.hp ? `<b>${m.hp.hp}${m.hp.max != null ? `<span> / ${m.hp.max}</span>` : "<span> HP</span>"}${
          m.hp.temp ? `<span> +${m.hp.temp}</span>` : ""}</b>` : ""}
        ${m.ac != null ? `<span>AC ${m.ac}</span>` : ""}
      </div>
    </li>`).join("");
}

function drawRoom() {
  const v = ROOM || { order: [], round: 0, inCombat: false };
  const moved = v.inCombat && v.turnId !== ROOM_TURN;
  const turned = v.inCombat && v.round !== ROOM_ROUND;
  ROOM_TURN = v.inCombat ? v.turnId : "";
  ROOM_ROUND = v.inCombat ? v.round : 0;

  el("roomRound").textContent = v.inCombat ? `Round ${v.round}` : "Initiative";
  // The round landing. The number is not replaced, only its text, so the animation has to be taken
  // off and put back with a reflow between — a class that is already there animates nothing.
  if (turned) beat(el("roomRound"));
  const turn = v.order.find(r => r.id === v.turnId);
  el("roomSub").textContent = !v.order.length ? "Nothing is running."
    : v.inCombat ? (turn ? `${turn.name}${turn.player ? ` — ${turn.player}` : ""} is up` : "")
    : "Rolled, not started.";
  // The room reads the order as a QUEUE, not as a table of initiative numbers: whoever is up is at
  // the top, and the moment their turn ends they drop to the bottom, behind the line where the next
  // round begins. Everybody at the table can see how far away their turn is without counting past
  // the people who have already gone. The DM's board keeps the plain initiative order — that one is
  // for editing, and a list that moves under the cursor is a list you mistype into.
  const idx = v.inCombat ? v.order.findIndex(r => r.id === v.turnId) : -1;
  const queue = idx > 0 ? [...v.order.slice(idx), ...v.order.slice(0, idx)] : v.order;
  // Where this round ends: everybody after this line acts again in the next one.
  const breakAt = idx >= 0 ? v.order.length - idx : -1;
  el("roomList").innerHTML = queue.map((r, i) => `
    ${i === breakAt ? roundBreak(v.round + 1) : ""}
    ${r.kind === "event" ? `
    <li class="ev ${r.id === v.turnId && v.inCombat ? `on${moved ? " lands" : ""}` : ""}
               ${breakAt >= 0 && i >= breakAt ? "later" : ""}">
      <div class="r-init">${r.init == null ? "—" : r.init}</div>
      <div class="r-ev"><i>◆</i><b>${esc(r.name)}</b></div>
    </li>` : `
    <li class="${r.id === v.turnId && v.inCombat ? `on${moved ? " lands" : ""}` : ""} ${r.down ? "down" : ""}
               ${breakAt >= 0 && i >= breakAt ? "later" : ""}">
      <div class="r-init">${r.init == null ? "—" : r.init}</div>
      ${v.show.portraits !== false ? `<div class="r-face">${r.img
        ? `<img src="${escQ(imgSrc(r.img))}" alt="">` : `<span>${r.kind === "pc" ? "◉" : "✦"}</span>`}</div>` : ""}
      <div class="r-id">
        <b>${esc(r.name)}${r.slots > 1 ? ` <i class="r-turnof">turn ${r.slot + 1} of ${r.slots}</i>` : ""}</b>
        ${r.player ? `<span>${esc(r.player)}${r.wounds ? ` · ${r.wounds} Wound${r.wounds > 1 ? "s" : ""}` : ""}</span>` : ""}
        ${r.conditions?.length ? `<span class="cons">${r.conditions.map(esc).join(" · ")}</span>` : ""}
        ${roomCounters(r)}
        ${roomEcon(r)}
      </div>
      <div class="r-hp">
        ${r.hp ? (r.hp.max != null && r.hp.hp != null
            ? `<b>${r.hp.hp}<span> / ${r.hp.max}</span>${r.hp.temp ? `<span> +${r.hp.temp}</span>` : ""}</b>`
            : `<b class="w-${String(r.hp.word).toLowerCase()}">${esc(r.hp.word)}</b>`)
          : ""}
        ${// The server has already decided these: a monster's are null until it has been revealed
          // on the row, so nothing is withheld by a browser.
          [r.ac != null ? `AC ${r.ac}` : "", r.dc != null ? `DC ${r.dc}` : ""]
            .filter(Boolean).map(t => `<span>${t}</span>`).join("")}
      </div>
    </li>${// Only while their commander is up (Juan, 2026-12-01: "only show the sub turns when the
          // main turn is active") — the rest of the round the wall shows the order and nothing else.
          r.id === v.turnId && v.inCombat ? roomMinionRows(r, { on: true, later: false }) : ""}`}`).join("");
  el("roomFoot").textContent = v.order.length
    ? "Once Upon a Star ★ — this screen follows the DM's board."
    : "";
  drawSplash(v, turn);
  fitRoom();
}

// A gauge the room is meant to be watching: a Break Gauge filling, a dragon's breath gathering,
// charges left on the thing holding the ceiling up. Only what the DM has revealed on the row ever
// reaches this screen, so there is nothing to withhold here — the list is either empty or it is the
// thing the table is chasing, and it is drawn loudly on purpose.
//
// Pips while there are few enough to read from across a room, a number once there are not: the same
// rule, and the same helper, the DM's own chips use. A FULL gauge takes the brass, because "it's
// full" is the one state the table has to notice without being told twice.
function roomCounters(r) {
  const list = r.counters || [];
  if (!list.length) return "";
  return `<span class="r-ctrs">${list.map(c => `<i class="${
    c.max != null && c.n >= c.max ? "full" : ""}"><b>${esc(c.name)}</b><span>${
    c.max != null ? pips(c.n, c.max) : c.n}</span></i>`).join("")}</span>`;
}

// What is left of a creature's turn, on the room's own screen. Nothing here is clickable — it is
// not anybody's board — so a spent one is simply dark and the ones still in hand are lit. It sits
// inside the name's cell rather than in a column of its own: the row's grid is redefined by each of
// `fitRoom`'s four density steps, and a fifth column would be four more places to keep in step.
//
// It is drawn even when the whole turn is still in hand, because the question the table asks is
// "has it used its reaction" — and four dark icons on the row that has already gone answers it
// just as plainly as four lit ones on the row that has not.
function roomEcon(r) {
  const e = r.econ;
  if (!e) return "";
  return `<span class="r-econ">${TURN_SLOTS.map(k => {
    const allow = Math.max(0, e.allow[k] || 0);
    if (!allow) return "";
    const left = Math.max(0, allow - (e.used[k] || 0));
    return `<i class="${left ? "" : "spent"}" title="${escQ(TURN_NAME[k])}">${TURN_ICON[k]}${
      allow > 1 ? `<b>${left}</b>` : ""}</i>`;
  }).join("")}</span>`;
}

// Nobody walks over to scroll a television, so the order is MEASURED against the screen rather
// than guessed at from how many rows there are: tighten once, tighten again, and a fight with a
// dozen things in it still ends above the bottom edge.
function fitRoom() {
  const room = document.querySelector(".ini-room");
  if (!room) return;
  const b = document.body;
  // Its BOTTOM against the screen's, not its height: the bar sits above it and takes fifty pixels
  // that a height comparison would hand out twice.
  const fits = () => room.getBoundingClientRect().bottom <= innerHeight - 6;
  // The steps tighten the rows AND the space around them — a screen full of rows is not the place
  // for a forty-pixel header margin.
  for (const step of ["", "rm-dense", "rm-denser", "rm-tiny"]) {
    b.classList.remove("rm-dense", "rm-denser", "rm-tiny");
    if (step) b.classList.add(step);
    if (fits()) return;
  }
}
addEventListener("resize", () => { if (ASROOM || document.body.classList.contains("as-room")) fitRoom(); });

// The line the round turns on. Not a row — a rule with the next round's number sitting in it.
const roundBreak = n => `<li class="room-break"><span>Round ${n}</span></li>`;

// ── Whose turn it is, in the corner ────────────────────────
// A character's own painting, bottom left, while their turn is up: the table looks at the person
// whose turn it is instead of at a row of text. The picture is fetched by URL, once, and then the
// browser has it — the four-second poll carries a character id, never an image. It changes to the
// bloodied one from a tenth of their maximum hit points downwards.
let SPLASH_NOW = "";
function drawSplash(v, turn) {
  const box = el("splash"); if (!box) return;
  const on = v.inCombat && v.show?.splash !== false;
  // A monster with a painting on its library entry is a splash like anybody else's. Only one with
  // NOTHING uploaded — or with the monster switch off, in which case the server sent no splash at
  // all — falls back to the bust. `turn.splash.lib` is what tells the two apart.
  const monster = on && turn?.kind === "npc" && !turn?.splash?.lib;
  // An event's turn raises the event itself. Not for decoration: with nothing here the panel would
  // collapse and the whole order would jump sideways every time the lair acted — and the room may
  // as well be told what is happening, since the DM is about to read it out anyway.
  const event = on && turn?.kind === "event";
  const sp = on && !monster && !event ? turn?.splash : null;
  // A character with no uploaded splash falls back to the full painting behind their plate, so a
  // party that has plates has this working before anybody paints anything. A MONSTER has only the
  // picture it was added with, which is a 192px square — so it is framed as a bust rather than
  // stretched into a figure it was never going to fill, and when it is bloodied the frame is shown
  // in blood. With no picture at all it is a mark in the same frame, which reddens the same way.
  const want = event
    ? `ev:${turn.id}:${turn.name}`
    : monster
    ? `mon:${turn.id}:${turn.img ? "pic" : "mark"}:${turn.bloodied ? "hurt" : "whole"}`
    : !sp ? (on && turn?.full ? `plate:${turn.full}` : "")
    : `${sp.lib ? `lib${sp.lib}` : sp.id}:${
        sp.bloodied && sp.hurt ? "hurt" : sp.normal ? "normal" : sp.hurt ? "hurt" : ""}`;
  // The picture is only rebuilt when it actually changes — rewriting the <img> every four seconds
  // would restart the fade and flicker on the wall. The numbers under it are redrawn whenever they
  // move, which is the whole point of having them there.
  if (want === SPLASH_NOW) {
    const plate = box.querySelector(".spl-stats");
    const html = splashStats(turn);
    if (plate && plate.outerHTML !== html) plate.outerHTML = html;
    // A monster carries its word instead of a plate, and that word moves without the picture doing.
    // Any monster, bust or painting — both put the word in the same place.
    const word = box.querySelector(".spl-name span");
    if (turn?.kind === "npc" && word && turn.hp?.word && word.textContent !== turn.hp.word)
      word.textContent = turn.hp.word;
    return;
  }
  SPLASH_NOW = want;
  // The order starts where the splash ends, so it has to know whether there is one. In a fight
  // there always is — a monster with no picture still gets its mark — so this only moves when the
  // fight starts and stops, never between turns.
  document.body.classList.toggle("spl-on", !!want);
  if (!want) { box.className = "room-splash"; box.innerHTML = ""; return; }

  // ── The slide that never played ──────────────────────────
  // `.room-splash` sits at `translateX(-28px)` and no opacity, and `.in` brings it home over a
  // third of a second. It was written that way from the start and it only ever ran ONCE, on the
  // first picture of the fight: every turn after that the class was already there, so the browser
  // was handed the same state twice and transitioned nothing. The picture simply swapped.
  //
  // So the box is put back to the state the slide comes FROM, filled, and only then brought in —
  // with the layout read in between, or the two assignments collapse into one and nothing moves.
  const show = (cls, html) => {
    box.className = cls;
    box.innerHTML = html;
    void box.offsetWidth;
    box.classList.add("in");
  };
  // `API_BASE` because this page is served from `initiative/`: a bare "api/…" would ask the server
  // for `initiative/api/…`, which is nothing at all.
  const hurt = want.endsWith(":hurt") || want.endsWith("hurt");
  if (want.startsWith("ev:")) {
    show("room-splash ev", `<div class="ev-splash"><i>◆</i><b>${esc(turn.name)}</b></div>`);
    return;
  }
  if (want.startsWith("mon:")) {
    show(`room-splash mon${turn.bloodied ? " hurt" : ""}`, `
      <div class="mon-frame ${turn.img ? "" : "mark"}">
        ${turn.img ? `<img src="${escQ(imgSrc(turn.img))}" alt="">` : `<span>✦</span>`}
      </div>
      <div class="spl-name"><b>${esc(turn.name)}</b>${
        turn.hp?.word ? `<span>${esc(turn.hp.word)}</span>` : ""}</div>`);
    return;
  }
  // `API_BASE` because this page is served from `initiative/`: a bare "api/…" would ask the server
  // for `initiative/api/…`, which is nothing at all.
  const [who, kind] = want.split(":");
  const src = want.startsWith("plate:")
    ? imgSrc(want.slice(6))
    // A monster's hangs on its library entry, a character's on the character.
    : who.startsWith("lib")
    ? `${API_BASE}api/initiative/library/${who.slice(3)}/art/${kind}`
    : `${API_BASE}api/characters/${who}/art/${kind}`;
  show("room-splash" + (hurt ? " hurt" : ""), `<img src="${escQ(src)}" alt="">
    <div class="spl-name"><b>${esc(turn.name)}</b>${
      turn.player ? `<span>${esc(turn.player)}</span>`
      : turn.kind === "npc" && turn.hp?.word ? `<span>${esc(turn.hp.word)}</span>` : ""}</div>
    ${splashStats(turn)}`);
}

// ── The plate under the splash ─────────────────────────────
// Their own numbers, framed around the picture: what the table reads out loud every round anyway —
// hit points, the two numbers other people roll against, their scores, and what they can still
// cast. A PC's sheet is theirs and already says all of it; this only saves somebody asking.
const SCORE_ORDER = ["str", "dex", "con", "int", "wis", "cha"];
function splashStats(turn) {
  const s = turn.stats;
  if (!s) return "";
  const hp = turn.hp || {};
  const pct = hp.max ? Math.max(0, Math.min(100, Math.round((hp.hp / hp.max) * 100))) : 0;
  const slots = Object.entries(s.slots || {}).sort((a, b) => a[0] - b[0]);
  const roman = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];
  return `<div class="spl-stats">
    ${hp.max != null ? `<div class="spl-hp">
      <div class="spl-bar ${pct >= 60 ? "" : pct >= 30 ? "mid" : "low"}"><i style="width:${pct}%"></i></div>
      <div class="spl-hpn"><b>${hp.hp}</b><s>/${hp.max}</s>${hp.temp ? `<em>+${hp.temp}</em>` : ""}</div>
    </div>` : ""}
    <div class="spl-line">
      ${s.ac != null ? `<span><b>${s.ac}</b>AC</span>` : ""}
      ${s.dc != null ? `<span><b>${s.dc}</b>DC</span>` : ""}
      ${s.speed ? `<span><b>${s.speed}</b>SPD</span>` : ""}
      ${s.pp ? `<span><b>${s.pp}</b>PP</span>` : ""}
      ${s.level ? `<span><b>${s.level}</b>LV</span>` : ""}
    </div>
    <div class="spl-abil">${SCORE_ORDER.filter(k => s.abilities?.[k]).map(k => `
      <div><i>${k.toUpperCase()}</i><b>${sign(s.abilities[k].mod)}</b><s>${s.abilities[k].score}</s></div>`).join("")}</div>
    ${slots.length || s.grimm?.total ? `<div class="spl-slots">
      ${slots.map(([lv, k]) => `<div><i>${roman[lv] || lv}</i>${
        // Pips while they can be counted at six feet; a fraction once there are too many.
        k.max > 6 ? `<b>${k.max - k.used}/${k.max}</b>`
          : `<u>${"●".repeat(Math.max(0, k.max - k.used))}${"○".repeat(Math.min(k.max, k.used))}</u>`}</div>`).join("")}
      ${s.grimm?.total ? `<div class="spl-grimm" title="${escQ(s.grimm.name || "Grimm")}">
        <i>G</i><u>${"●".repeat(Math.max(0, s.grimm.left))}${
          "○".repeat(Math.max(0, s.grimm.total - s.grimm.left))}</u></div>` : ""}
    </div>` : ""}
    ${[s.inspiration ? `${s.inspiration} Inspiration` : "",
       turn.wounds ? `${turn.wounds} Wound${turn.wounds > 1 ? "s" : ""}` : "",
       s.exhaustion ? `Exhaustion ${s.exhaustion}` : "",
       s.dreamExhaustion ? `${esc(s.dreamExhaustionName || "Dream")} ${s.dreamExhaustion}` : ""]
      .filter(Boolean).map(t => `<span class="spl-tag">${t}</span>`).join("")}
  </div>`;
}

// ═══════════════════════════════════════════════════════════
//  POLL AND BOOT
// ═══════════════════════════════════════════════════════════
// A PC's hit points, AC, conditions, Wounds, slots and both Exhaustions are read LIVE from their
// sheet — that is the whole point of this board — so how fast they arrive is how true the board is.
// It used to be a whole board fetched every four seconds in a fight and every twelve out of one,
// which meant a player could change something, watch their own screen move, and watch the DM's
// not — for ten seconds, which at a table is long enough to roll on the old number.
//
// So the question asked on the timer is no longer "give me the board". It is "has anything
// changed?" — nine counters, a few dozen bytes, about once a second (`/api/initiative/rev`,
// boardRev in server/server.js). A whole board is fetched only when one of them has moved, which in
// practice is the moment somebody writes something and almost never otherwise. The board is a
// second behind instead of ten, and the wire carries less than it did before.
//
// Three safety nets, because a tool that silently stops updating is the thing being fixed and not
// something to swap for a cleverer version of:
//
//   · A WHOLE BOARD every twenty seconds regardless, so a change no counter happens to notice is
//     caught anyway rather than never.
//   · THE OLD BEHAVIOUR if the cheap question is not answered at all — an older server, a proxy
//     eating the route — rather than a page that quietly stops asking.
//   · A PULL THE MOMENT THE PAGE COMES BACK, which is the staleness nobody had covered: nothing
//     polls in a hidden tab, so a DM who looked at a sheet in another window and came back was
//     reading numbers from before they left until the next tick came round.
const REV_TICK = 1100;         // in a fight: how often the cheap question is asked
const REV_IDLE = 3300;         // out of one
const FULL_EVERY = 20000;      // a whole board regardless of the counters
let LAST_REV = "";             // the stamp the board on the screen was drawn from
let REV_OK = true, REV_FAILS = 0;
let lastFull = 0, lastAsk = 0;

// Every fetch of the board goes through ONE chain, so two can never be in the air at once and an
// older answer can never land on top of a newer one. With a bare timer and a request that took
// longer than the gap, that was not theoretical: several would be in flight and the party was drawn
// from whichever happened to arrive last. It also means a pull asked for straight after a write —
// `hit`, `bumpWound` — begins after that write's own pull has finished, so it sees the write.
let CHAIN = Promise.resolve();
function pull() {
  CHAIN = CHAIN.then(pullNow, pullNow);
  return CHAIN;
}

// Never throws: the callers are a timer and a handful of handlers after a write, and a dropped poll
// is the next poll's problem. Returns whether the board on the screen is now the server's.
async function pullNow() {
  const ctl = new AbortController();
  const bail = setTimeout(() => ctl.abort(), 8000);
  let d;
  try { d = await api("GET", "api/initiative" + (ASROOM ? "?view=1" : ""), null, { signal: ctl.signal }); }
  catch { return false; }
  finally { clearTimeout(bail); }

  lastFull = Date.now();
  // The stamp this board was drawn from, taken from the same read that drew it. See boardRev.
  if (typeof d.rev === "string") LAST_REV = d.rev;
  if (d.role !== "dm" || ASROOM) {
    // The DM previewing the room is served the player's own resolved view (`?view=1`), so the
    // preview is the television rather than a drawing of it.
    ROOM = d.view || ROOM;
    drawRoom();
    return true;
  }
  PARTY = d.party || [];
  if (d.emotions?.length) EMOTIONS = d.emotions;
  if (d.grades?.length) GRADES = d.grades;
  if (d.renown?.length) RENOWN = d.renown;
  if (d.grimmStages?.length) GRIMM_STAGES = d.grimmStages;
  if (d.grimmSlots) GRIMM_SLOTS = d.grimmSlots;
  SAVED = d.encounters || [];
  if (!DIRTY && !PUSHING) S = { ...S, ...d.state };
  draw(true);
  return true;
}

// The cheap question. A route that is not there — or two failures of any kind — and the page goes
// back to fetching the whole board on a timer, which is slower but is never silent.
async function askRev() {
  const ctl = new AbortController();
  const bail = setTimeout(() => ctl.abort(), 5000);
  try {
    const d = await api("GET", "api/initiative/rev", null, { signal: ctl.signal });
    REV_FAILS = 0;
    if (typeof d.rev !== "string") { REV_OK = false; return true; }
    return d.rev !== LAST_REV;
  } catch {
    if (++REV_FAILS >= 2) REV_OK = false;
    return false;
  } finally { clearTimeout(bail); }
}

setInterval(async () => {
  if (document.hidden) return;
  // A press whose release never arrived — the pointer left the window, the button came up over a
  // dialog — would leave the board held shut for good. After a second and a half it is not a click
  // any more. The draw is still a soft one, so an open dropdown keeps its own panel.
  if (REDRAW && POINTER && Date.now() - REDRAW_AT > 1500) { POINTER = false; draw(true); }

  const fighting = ASROOM ? !!ROOM?.inCombat : !!S?.inCombat;
  const now = Date.now();
  // Without the cheap question there is nothing to ask but for the board itself — the old two
  // rates, four seconds and twelve.
  const gap = REV_OK ? (fighting ? REV_TICK : REV_IDLE) : (fighting ? 4000 : 12000);
  if (now - lastAsk < gap - 60) return;
  lastAsk = now;

  // The board fetched regardless of the counters, and painted regardless of what is cached.
  if (!REV_OK || now - lastFull > FULL_EVERY) { FORCE = true; await pull(); return; }
  if (await askRev()) await pull();
}, 400);

// Coming back to the page. ⚠️ Two events, for the reason the character sheet gives in app.js:
// `visibilitychange` catches a tab switched away from and back, and `focus` catches the board and a
// sheet open SIDE BY SIDE in two windows, where neither page is ever hidden and visibilitychange
// never fires. Both fire on a tab switch, hence the guard.
let lastWake = 0;
function wake() {
  if (document.hidden) return;
  const now = Date.now();
  if (now - lastWake < 700) return;
  lastWake = now;
  lastAsk = now;              // the tick needs no second look right behind this one
  pull();
}
document.addEventListener("visibilitychange", wake);
window.addEventListener("focus", wake);

// Space, N and → are the next turn; B and ← go back; R rolls the monsters; A opens the drawer. Not
// while something is being typed into, and not while a dialog is open.
document.addEventListener("keydown", e => {
  if (ASROOM || !S || e.metaKey || e.ctrlKey || e.altKey) return;
  // Escape is the one key the drawer takes while a field has the cursor — it is how you get out of
  // a half-typed monster without reaching for the mouse.
  if (e.key === "Escape" && ADDOPEN && !el("dlg").open) { e.preventDefault(); return toggleAdd(false); }
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) return;
  if (el("dlg").open) return;
  const k = e.key.toLowerCase();
  if (k === "a") { e.preventDefault(); return toggleAdd(); }
  if (k === " " || k === "n" || k === "arrowright") { e.preventDefault(); nextTurn(); }
  else if (k === "b" || k === "arrowleft") { e.preventDefault(); prevTurn(); }
  else if (k === "r") { e.preventDefault(); rollAll(); }
});

// The DM's own preview of the room, and the URL a player opens. #player forces the second screen
// even for the DM, so the television and the laptop are the same page with the same link.
window.addEventListener("hashchange", () => location.reload());

async function boot() {
  ASROOM = location.hash === "#player";
  let me = null;
  try { me = await fetch(API_BASE + "api/me"); } catch (e) {}
  if (!me || me.status === 404)
    return showLocked("This board needs the app's own server — there are no accounts on a static host.");
  if (!me.ok) { el("gate").hidden = false; el("gateUser").focus(); return; }
  ME = (await me.json()).user;

  el("whoBtn").textContent = ME.displayName;
  el("who").hidden = false;

  let d;
  try { d = await api("GET", "api/initiative" + (ASROOM ? "?view=1" : "")); }
  catch (err) { return showLocked(err.message); }

  // The stamp this first board was drawn from, so the cheap question has something to compare
  // against from the first tick rather than fetching a whole board to find out it has nothing.
  if (typeof d.rev === "string") LAST_REV = d.rev;
  lastFull = Date.now();

  if (d.role === "dm" && !ASROOM) {
    S = d.state; PARTY = d.party || []; SAVED = d.encounters || [];
    EMOTIONS = d.emotions || []; GRADES = d.grades || []; RENOWN = d.renown || [];
    if (d.grimmStages?.length) GRIMM_STAGES = d.grimmStages;
    if (d.grimmSlots) GRIMM_SLOTS = d.grimmSlots;
    el("board").hidden = false;
    document.body.classList.toggle("add-open", ADDOPEN);
    // An empty board is a board somebody is about to fill: the drawer opens itself once.
    if (!S.combatants.length && !ADDOPEN) toggleAdd(true);
    draw();
    // Once, and off the critical path: the board is on the screen before the libraries land, because
    // the fight is what the DM opened this page for. None of the three is on the poll — sixty
    // creatures, eighty-five conditions and the engine's target list change about once a month, and
    // a megabyte down the wire fifteen times a minute is how a board starts stuttering mid-fight.
    pullLib(); pullConds(); pullTargets();
  } else {
    // A player — or the DM holding the second screen. Either way, no board.
    document.body.classList.add("as-room");
    el("room").hidden = false;
    if (d.role === "dm") { el("bar").classList.add("room-bar"); }
    ROOM = d.view || { order: [], round: 0, inCombat: false, show: {} };
    drawRoom();
    if (d.role === "dm") await pull();
  }
}

function showLocked(why) {
  el("locked").hidden = false;
  el("lockedWhy").textContent = why;
}

document.addEventListener("click", e => {
  document.querySelectorAll("details.more[open]").forEach(d => { if (!d.contains(e.target)) d.open = false; });
});

document.addEventListener("DOMContentLoaded", boot);
