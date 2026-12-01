// A Servant's statblock, read and turned into a sheet (CS-115).
//
// The fixtures are TRANSCRIBED from the vault's Servant notes — the header line, the stats table and
// the ability table, which are the only parts the reader looks at. They are inline rather than read
// from the vault because the vault sits outside this repository and the deployed copy has none of it.
// Run with:  node --test sheet/test/

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as S from "../js/statblock.js";
import * as R from "../js/rules.js";

// Catrin, as his Base note states him.
const CATRIN = `---
tags:
  - Servant
---

# Catrin
*Servant of [[Salomon Lev'nali]] · [[Gate of Caelum]]*
**Human (Skeleton) Bard 11 — College of Valor · CR 15**

## Stats

| Attribute | Value |
| --- | --- |
| **HP** | 80 (11d8 + 22) |
| **CR** | 15 |
| **AC** | **16** (breastplate) — **18** with a shield up *(College of Valor proficiencies)* |
| **Speed** | 30 ft. |

### Ability Scores

| STR | DEX | CON | INT | WIS | CHA |
| --- | --- | --- | --- | --- | --- |
| 9 (−1) | 15 (+2) | 14 (+2) | 11 (+0) | 13 (+1) | 20 (+5) |
`;

// Silence — the one soul with no class levels. Note the *italics* inside the bold line, which is what
// a stricter header pattern would have refused.
const SILENCE = `# Silence
**Legendary Summon · Tier III — *Execution Rite* · CR 15**

| **HP** | 260 |
| **CR** | 15 |
| **AC** | 20 |
| **Speed** | 40 ft. |

| 16 (+3) | 22 (+6) | 20 (+5) | 24 (+7) | 16 (+3) | 12 (+1) |
`;

test("the reader takes Catrin's numbers off his own note", () => {
  const r = S.sbRead(CATRIN);
  assert.equal(r.ac, "16");          // the stats table, not the "18 with a shield" further along
  assert.equal(r.hp, "80");
  assert.equal(r.hd, "11d8 + 22");
  assert.equal(r.cr, "15");
  assert.deepEqual([r.str, r.dex, r.con, r.int, r.wis, r.cha], [9, 15, 14, 11, 13, 20]);
});

test("the soul's own line says what it is, and its class level", () => {
  assert.deepEqual(S.readHeader(CATRIN),
    { line: "Human (Skeleton) Bard 11 — College of Valor · CR 15", classLevel: 11 });
  // A Legendary Summon has NO class level — and the "CR 15" at the end must never be read as one.
  const s = S.readHeader(SILENCE);
  assert.equal(s.classLevel, null);
  assert.equal(s.line, "Legendary Summon · Tier III — Execution Rite · CR 15");
});

test("a wikilinked subclass is read as its name", () => {
  const h = S.readHeader("**Monk 11 — [[Way of the Shifting Sand]] · CR 15**");
  assert.equal(h.line, "Monk 11 — Way of the Shifting Sand · CR 15");
  assert.equal(h.classLevel, 11);
});

test("a soul becomes a sheet: Catrin", () => {
  const { name, level, sheet } = S.servantSeed({ name: "Catrin", text: CATRIN, vault: true });
  assert.equal(name, "Catrin");
  assert.equal(level, 11);
  assert.equal(sheet.ac, 16);
  assert.equal(sheet.maxHp, 80);
  assert.equal(sheet.hp, 80);
  assert.equal(sheet.speed, 30);
  assert.equal(sheet.hitDice, "11d8");           // the dice, without the Constitution term
  assert.equal(sheet.abilities.cha, 20);
  assert.equal(sheet.servant.classLevel, 11);
  // The class is DESCRIBED, never taken: taking it would pull a whole SRD feature list onto the
  // sheet, and two of the six souls are homebrew subclasses the SRD has never heard of.
  assert.deepEqual(sheet.classes, []);
  // The prose the reader does not parse lands in Notes, frontmatter stripped.
  assert.ok(sheet.notes.startsWith("# Catrin"));
  assert.ok(!sheet.notes.includes("tags:"));
  // And it reads CR 15 by the sheet's own table.
  assert.equal(R.adventurerCr(level), 15);
});

test("a soul with no class level is placed by its CR, read backwards off the same table", () => {
  const { level, sheet } = S.servantSeed({ name: "Silence", text: SILENCE, vault: true });
  assert.equal(sheet.servant.classLevel, null);
  assert.equal(sheet.servant.cr, "15");
  assert.equal(level, 11);                        // the level whose Adventurer CR is 15
  assert.equal(sheet.maxHp, 260);
  assert.equal(sheet.ac, 20);
  assert.equal(sheet.hitDice, "");                // a Legendary Summon has no hit dice to roll
  assert.equal(S.levelForCr("15"), 11);
  assert.equal(S.levelForCr("16"), 11);           // between rows: the highest level not past it
  assert.equal(S.levelForCr("1/2"), 1);
  assert.equal(S.levelForCr(""), 1);
});

test("a speed is its FIRST number, never every digit in the cell run together", () => {
  // Caught on the first run against the real notes: stripping every non-digit read Ishmar's
  // "50 ft. (Unarmored Movement +20)" as 5020 and Zenith's conditional fly speed as 3030.
  const ishmar = CATRIN.replace("| **Speed** | 30 ft. |", "| **Speed** | 50 ft. *(Unarmored Movement +20)* |");
  const zenith = CATRIN.replace("| **Speed** | 30 ft. |", "| **Speed** | 30 ft. — fly 30 ft. while *Radiant Soul* is active |");
  assert.equal(S.servantSeed({ name: "Ishmar", text: ishmar, vault: true }).sheet.speed, 50);
  assert.equal(S.servantSeed({ name: "Zenith", text: zenith, vault: true }).sheet.speed, 30);
});

test("the player's own numbers win over the note, as they do in the Companion", () => {
  const { sheet, level } = S.servantSeed({ name: "Catrin", text: CATRIN, vault: true,
    edits: { hp: "92", ac: "", cha: 22, level: 9 } });
  assert.equal(sheet.maxHp, 92);                  // edited
  assert.equal(sheet.ac, 16);                     // "" means unchanged, exactly as `sbAll` reads it
  assert.equal(sheet.abilities.cha, 22);
  assert.equal(level, 11);                        // the note's class level outranks a stray edit
});

test("a soul the player wrote is seeded from the statblock the Companion keeps whole", () => {
  const { name, level, sheet } = S.servantSeed({ name: "Choirless Thing", vault: false,
    edits: { name: "Choirless Thing", cr: "2", hp: "18", ac: "12", speed: "30 ft.",
             str: 10, dex: 14, con: 12, int: 6, wis: 10, cha: 16, body: "It sings, badly." } });
  assert.equal(name, "Choirless Thing");
  assert.equal(level, 1);                         // CR 2 is below the table's level-2 row (CR 3)
  assert.equal(sheet.maxHp, 18);
  assert.equal(sheet.abilities.cha, 16);
  assert.equal(sheet.notes, "It sings, badly.");
});

test("vault keys are the Companion's: by name, never by position", () => {
  assert.equal(S.vaultKey("Alaric D'Arquen"), "vault:alaric-d-arquen");
  assert.equal(S.vaultKey("Catrin"), "vault:catrin");
});

// ⚠️ THE GUARANTEE THE FILE'S HEADER PROMISES. The reader is a PORT of the Companion's `sbRead`, and
// if the two ever read different numbers off the same note a soul has two armour classes. So this
// loads the Companion's own function out of grimms/js/panels.js and runs both over the same notes.
// Change one reader without the other and this fails — which is the point of it.
test("the port reads every note exactly as the Companion's own sbRead does", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const panels = fs.readFileSync(path.join(here, "../../grimms/js/panels.js"), "utf8");
  const src = panels.match(/function sbRead\(text\) \{[\s\S]*?\n\}/);
  assert.ok(src, "found sbRead in grimms/js/panels.js");
  const ctx = vm.createContext({ ABILS: ["str", "dex", "con", "int", "wis", "cha"] });
  vm.runInContext(`${src[0]}; this.companionRead = sbRead;`, ctx);

  const notes = [CATRIN, SILENCE,
    CATRIN.replace("| **Speed** | 30 ft. |", "| **Speed** | 50 ft. *(Unarmored Movement +20)* |"),
    "Armor Class 14\nHit Points 45 (6d10 + 12)\nSpeed 30 ft.\nChallenge 3",   // loose 5e wording
    "nothing a statblock would say"];
  for (const n of notes)
    assert.deepEqual({ ...S.sbRead(n) }, { ...ctx.companionRead(n) });
});
