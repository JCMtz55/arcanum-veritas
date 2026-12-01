// Reading a Servant's statblock, and turning one into a character sheet (CS-115).
//
// WHY THIS FILE EXISTS. The Grimm Companion has read Servant statblocks out of their vault notes
// since October — `sbRead` in grimms/js/panels.js. Giving a Servant its own sheet means the SERVER
// has to read the same notes, and it cannot import the Companion: those are plain <script> files.
// So the reader is ported here, as a pure module with no DOM, exactly the way `targets.js` was lifted
// out of view.js for the same reason.
//
// ⚠️ THE TWO COPIES MUST AGREE. `sbRead` below is a line-for-line port of panels.js's, regexes and
// ordering included, and it is the one thing in this file that must never be "improved" on its own:
// if the Companion and a Servant's sheet read different numbers off the same note, the soul has two
// armour classes and nobody can say which is real. Change both or neither.

import * as rules from "./rules.js";

const ABILS = ["str", "dex", "con", "int", "wis", "cha"];

// ── The port ────────────────────────────────────────────────────────────
// A vault page's own stats table is tried FIRST, because the prose patterns are greedy about where
// they match (panels.js's own note): a page that merely mentions "Armor Class 14 + PB" in a
// transformed form would otherwise overwrite the real numbers. Table row, then line-leading label,
// then loose 5e wording.
export function sbRead(text) {
  const t = String(text || "");
  const pick = (...res) => { for (const re of res) { const m = t.match(re); if (m) return m[1].trim(); } return ""; };
  const out = {
    ac: pick(/\*\*AC\*\*\s*\|\s*\**(\d+)/i, /^\W*AC\b\W*(\d+)/im, /Armor Class\W*(\d+)/i),
    hp: pick(/\*\*HP\*\*\s*\|\s*\**(\d+)/i, /^\W*HP\b\W*(\d+)/im, /Hit Points\W*(\d+)/i),
    hd: pick(/\*\*HP\*\*\s*\|\s*\**\d+\s*\(([^)]+)\)/i, /Hit Points\W*\d+\s*\(([^)]+)\)/i),
    speed: pick(/^\W*Speed\W*\|?\s*([^|\n]+)/im),
    cr: pick(/\*\*CR\*\*\s*\|\s*\**([\d/]+)/i, /^\W*CR\b\W*([\d/]+)/im,
             /Challenge(?: Rating)?\W*([\d/]+)/i, /\*\*Base\*\*\s*\|[^|]*\|\s*\**([\d/]+)/),
  };
  const scores = [...t.matchAll(/(\d{1,2})\s*\(\s*[+−–-]?\s*\d+\s*\)/g)].map(m => +m[1]);
  if (scores.length >= 6) ABILS.forEach((a, i) => { out[a] = scores[i]; });
  return out;
}

// A vault soul's key, from its NAME — panels.js's `vaultKey`, and the same reason: it was once a
// folder index, and renaming one file silently re-pointed every soul's saved state.
export const vaultKey = name =>
  "vault:" + String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// What a player may override on a vault soul — panels.js's `EDITABLE`, Juan 2026-10-09: "its
// numbers, nothing else".
export const EDITABLE = ["level", "cr", "hp", "ac", "speed", ...ABILS];

// ── What the port does NOT read, said once ──────────────────────────────
// No saves, no skills, no senses, no traits, no actions. The Companion never parsed them either —
// they stay prose on the note. A seeded sheet therefore carries the NUMBERS and puts the prose in its
// Notes, and the player moves the rest across by hand. That is stated in the sheet, not hidden.

// The soul's own line — "**Human (Skeleton) Bard 11 — College of Valor · CR 15**" — the first line
// of the note that is bold from end to end. Its class LEVEL is the number closing the part before
// the first "—" or "·": "Bard 11". A Legendary Summon's line has no such number ("Legendary Summon ·
// Tier III …"), which is exactly how a classless soul is recognised — the "CR 15" at the end is
// after a separator, so it can never be mistaken for a level.
export function readHeader(text) {
  const raw = (String(text || "").match(/^\*\*(.+)\*\*\s*$/m) || [])[1] || "";
  const line = raw
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\*/g, "").replace(/\s+/g, " ").trim();
  const lead = line.split(/\s[—–·]\s/)[0] || "";
  const m = lead.match(/\b(\d{1,2})\s*$/);
  const classLevel = m ? Number(m[1]) : null;
  return { line, classLevel: classLevel >= 1 && classLevel <= 20 ? classLevel : null };
}

// A level for a soul that has none to read — a Legendary Summon, or a pasted statblock — taken from
// the SAME table the sheet uses to read CR from level, run backwards: the highest level whose
// Adventurer CR does not exceed the soul's own. CR 15 is level 11, which is what every other soul on
// the roster is. Deterministic and explainable, and only ever a starting point: Silence's note says
// it moves along "its own tier ladder", and nothing here pretends to know that ladder.
export function levelForCr(cr) {
  const c = Number(String(cr || "").split("/")[0]) || 0;
  if (!c) return 1;
  let best = 1;
  for (let l = 1; l <= 20; l++) if ((rules.ADVENTURER_CR[l] ?? Infinity) <= c) best = l;
  return best;
}

// The FIRST whole number in a value, never all of its digits run together. A speed cell is prose —
// Ishmar's reads "50 ft. (Unarmored Movement +20)" and Zenith's "30 ft. — fly 30 ft. while Radiant
// Soul is active" — and stripping every non-digit turned those into 5020 and 3030, caught on the
// first run against the real notes. The first number is the walking speed in both, which is what
// the sheet's one `speed` field means; a conditional fly speed stays in the Notes, where it is
// already written with its condition.
const toInt = v => { const m = String(v ?? "").match(/-?\d+/); return m ? Number(m[0]) : null; };
const stripFront = t => String(t || "").replace(/^---\n[\s\S]*?\n---\n?/, "").trim();

// ── A soul, as a character sheet ────────────────────────────────────────
// Pure: given what the Companion knows about one soul, return the row a new `characters` row needs.
//
//   vault soul   `text` is the Base note; `edits` are the player's EDITABLE overrides on top of it
//   own soul     `edits` IS the statblock (the Companion keeps a player-written one whole there)
//
// Returns `{ name, level, sheet }`. Nothing here touches the database.
export function servantSeed({ name, text, edits = {}, vault }) {
  const e = edits || {};
  const read = vault ? sbRead(text) : {};
  // The player's numbers win over the scrape, exactly as `sbAll` layers them — "" means unchanged.
  const num = k => { const v = (e[k] !== undefined && e[k] !== "") ? e[k] : read[k]; return toInt(v); };
  const header = vault ? readHeader(text) : { line: "", classLevel: null };
  const cr = String((e.cr !== undefined && e.cr !== "") ? e.cr : (read.cr || "")).trim();

  const level = Math.max(1, Math.min(20,
    header.classLevel ?? toInt(e.level) ?? levelForCr(cr)));

  const blank = rules.blankCharacter();
  const abilities = { ...blank.abilities };
  for (const a of ABILS) { const v = num(a); if (v != null) abilities[a] = v; }
  const maxHp = Math.max(1, num("hp") ?? blank.maxHp);
  const hd = String((read.hd || "")).match(/\d+d\d+/);

  const sheet = {
    ...blank,
    name,
    abilities,
    ac: num("ac") ?? blank.ac,
    maxHp, hp: maxHp,
    speed: num("speed") ?? blank.speed,
    hitDice: hd ? hd[0] : "",
    // Descriptive only, and deliberately not the class engine. Setting `classes` would pull an SRD
    // class's whole feature list onto the sheet, and two of these souls are homebrew subclasses the
    // SRD has never heard of (Way of the Shifting Sand). The line is what the note SAYS the soul is;
    // `classLevel` is whether it has a class level at all, which is what tells a Legendary Summon
    // apart; `cr` is the note's own, for the soul with no level to read one from.
    servant: { line: header.line || String(e.meta || "").trim(), classLevel: header.classLevel, cr },
    notes: vault ? stripFront(text) : String(e.body || ""),
  };
  return { name, level, sheet };
}
