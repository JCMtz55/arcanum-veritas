// The eleven minimum test fixtures from Character Sheet Requirements v1.5, plus the acceptance tests
// its appendices spell out for Fate, Dream Exhaustion and Honor.
//
// These are transcribed from the spec, not invented: when one of them fails, the engine is wrong, not
// the test. Run with:  node --test sheet/test/

import { test } from "node:test";
import assert from "node:assert/strict";
import * as R from "../js/rules.js";

// A character built from the blank sheet with only the fields a fixture names, so a test can never
// pass because of a number it did not set.
const pc = (over = {}) => ({ ...R.blankCharacter(), ...over,
  abilities: { ...R.blankCharacter().abilities, ...(over.abilities || {}) } });

// ── 1. Cognitive Saving Throw ───────────────────────────────────────────
// "Dream=16 (mod +3), STR=12 (+1), DEX=18 (+4); roll 10 => CogST 17, no proficiency.
//  A legacy Main Stat STR choice would yield 14, but only if explicitly selected as the active variant."
test("fixture 1 — CogST is Dream mod + highest of the six, without proficiency", () => {
  const ch = pc({ level: 5, abilities: { dream: 16, str: 12, dex: 18 } });
  assert.equal(R.abilityModifier(ch, "dream"), 3);
  assert.equal(R.cognitiveSavingThrow(ch, 10), 17);

  // Proficiency must not creep in: a CogST is not a check.
  const proficient = pc({ level: 5, abilities: { dream: 16, str: 12, dex: 18 }, skills: { incept: 2 } });
  assert.equal(R.cognitiveSavingThrow(proficient, 10), 17);

  // The highest of the six is DEX here, not the retired "Main Stat" STR reading that would give 14.
  assert.deepEqual(R.cognitiveSavingThrowSources(ch), { best: 4, tied: ["dex"] });
  assert.notEqual(R.cognitiveSavingThrow(ch, 10), 14);

  // Dream is excluded from the highest-of-six term — at Dream 16 it would otherwise win.
  const dreamy = pc({ level: 5, abilities: { dream: 20, str: 10, dex: 10 } });
  assert.equal(R.cognitiveSavingThrowSources(dreamy).best, 0);
});

// ── 2. Wounds, death saves and concentration ────────────────────────────
// "2 Wounds + 1 unhealed Injury => death-save DC 13; damage 28 => concentration DC max(10,14)+3=17.
//  After the sixth Wound creates a first Injury, Wounds reset to 1."
test("fixture 2 — Wounds and Injuries raise both DCs by +1 each", () => {
  assert.equal(R.deathSaveDC(2, 1), 13);
  assert.equal(R.concentrationDC(28, 2, 1), 17);

  // The floor(damage/2) term only matters once it beats 10.
  assert.equal(R.concentrationDC(6, 0, 0), 10);
  assert.equal(R.concentrationDC(28, 0, 0), 14);

  // Sixth Wound creates the first Injury, and Wounds reset to the active injury count, max five.
  assert.equal(R.INJURY_AT_WOUNDS, 6);
  assert.equal(R.woundsAfterInjury(1), 1);
  assert.equal(R.woundsAfterInjury(7), 5);

  // At most one Wound per turn however many triggers fired, unless the DM overrides it.
  assert.deepEqual(R.woundsFromTriggers(["critical", "zeroHp", "halfMaxHp"]), { wounds: 1, suppressed: 2 });
  assert.deepEqual(R.woundsFromTriggers(["critical", "zeroHp"], { dmOverride: true }), { wounds: 2, suppressed: 0 });

  // A 4th-level healing spell removes one Wound, +1 per level above 4th; nothing below 4th does.
  assert.equal(R.woundsRemovedBySpell(3), 0);
  assert.equal(R.woundsRemovedBySpell(4), 1);
  assert.equal(R.woundsRemovedBySpell(6), 3);
});

// ── 3. Honor and Morality ───────────────────────────────────────────────
// "Order=5, Chaos=5 => directional modifier 0. At Order=4, Chaos=6 => Chaos +2 / Order -2."
test("fixture 3 — axis totals are sums and the modifier is the signed difference", () => {
  assert.equal(R.axisModifier({ order: 5, chaos: 5 }, "chaos"), 0);
  assert.equal(R.axisModifier({ order: 4, chaos: 6 }, "chaos"), 2);
  assert.equal(R.axisModifier({ order: 4, chaos: 6 }, "order"), -2);

  // The spec's other worked example: Good 7 / Evil 3 gives +4 aligned, -4 opposed.
  assert.equal(R.axisModifier({ good: 7, evil: 3 }, "good"), 4);
  assert.equal(R.axisModifier({ good: 7, evil: 3 }, "evil"), -4);

  // Totals are plain sums, NOT ability-modifier arithmetic.
  assert.equal(R.honorTotal({ order: 6, chaos: 4 }), 10);
  assert.equal(R.moralityTotal({ good: 5, evil: 3 }), 8);

  // The owning note writes this sub-score as both "Order" and "Law"; either spelling must resolve.
  assert.equal(R.axisModifier({ order: 4, chaos: 6 }, "law"), -2);

  // HB-024: Good=7, Evil=3, Order=6, Chaos=4 => ((4)+(2))/2 = +3.
  assert.equal(R.corruptionSaveModifier({ good: 7, evil: 3, order: 6, chaos: 4 }), 3);
  // Rounded DOWN, including when negative.
  assert.equal(R.corruptionSaveModifier({ good: 0, evil: 1, order: 0, chaos: 0 }), -1);
});

// ── 4. Fabricate's two formulas ─────────────────────────────────────────
// "Dream 16 (+3), INT 14 (+2), proficiency +3 => general Fabricate +6, crafting Fabricate +8
//  (before situational bonuses); expertise changes proficiency contribution only once."
test("fixture 4 — general Fabricate is the skill, crafting adds Intelligence", () => {
  const ch = pc({ level: 5, abilities: { dream: 16, int: 14 }, skills: { fabricate: 1 } });
  assert.equal(R.proficiencyBonus(5), 3);
  assert.equal(R.fabricateGeneral(ch), 6);
  assert.equal(R.fabricateCrafting(ch), 8);

  // Expertise doubles the proficiency contribution once: 3 + 6 = 9, and 2 + 9 = 11. Never 3 + 6 + 6.
  const expert = pc({ level: 5, abilities: { dream: 16, int: 14 }, skills: { fabricate: 2 } });
  assert.equal(R.fabricateGeneral(expert), 9);
  assert.equal(R.fabricateCrafting(expert), 11);
});

// ── 5. Attunement across planes ─────────────────────────────────────────
// "In Ephemer, 3 baseline magic slots; in Insomnia, three additional Dreamlike slots become
//  available. Leaving Insomnia deactivates a Dreamlike item's effects but preserves the attunement
//  records. A Lucidlike item is in force in both planes and holds one slot in EACH pool."
//
// REVISED 2026-11-03. v1.5 originally wrote "Dreamlike/Lucidlike" as one thing in DM-14, HB-018 and
// this fixture, and the engine implemented it — down to a fixture item named "Lucidlike Mirror"
// that went dark in Ephemer. The item canon says the opposite in three places (Artificing Dream
// Items, Lucidite, the Glossary of Ephemer: "Dreamlike items cannot return to Ephemer; Lucidlike
// ones can"). Juan ruled for the item canon, and the spec was corrected rather than the engine
// bent around it.
test("fixture 5 — a Dreamlike attunement goes inactive off-plane without being lost", () => {
  const ch = pc({ attuned: [
    { name: "Etherium Twin Daggers" }, { name: "Cloak" }, { name: "Ring" },
    { name: "Dreamlike Lantern", dream: "dreamlike" }, { name: "Dreamlike Censer", dream: "dreamlike" },
  ] });

  const awake = R.attunement(ch, { inInsomnia: false });
  assert.equal(awake.baseline, 3);
  assert.equal(awake.used, 3);
  assert.equal(awake.active.length, 3);
  assert.equal(awake.inactive.length, 2);                       // suspended, not removed
  assert.equal(ch.attuned.length, 5);                           // the records survive

  const dreaming = R.attunement(ch, { inInsomnia: true });
  assert.equal(dreaming.active.length, 5);
  assert.equal(dreaming.inactive.length, 0);
  assert.equal(dreaming.insomniaSlots, 3);
});

test("fixture 5a — a Lucidlike item works in both planes and holds a slot in each pool", () => {
  const ch = pc({ attuned: [
    { name: "Cloak" },
    { name: "Dreammaker", dream: "lucidlike" },
    { name: "Dreamlike Lantern", dream: "dreamlike" },
  ] });

  const awake = R.attunement(ch, { inInsomnia: false });
  // The baseline pool holds the ordinary item AND the Lucidlike one; the Insomnia pool holds the
  // Dreamlike one AND the Lucidlike one. That double cost is what two-plane existence buys.
  assert.equal(awake.used, 2);
  assert.equal(awake.insomniaUsed, 2);
  assert.deepEqual(awake.onBaseline.map(i => i.name), ["Cloak", "Dreammaker"]);
  assert.deepEqual(awake.onInsomnia.map(i => i.name), ["Dreammaker", "Dreamlike Lantern"]);
  // Awake, only the Dreamlike one is suspended — the Lucidlike item is still in force.
  assert.deepEqual(awake.inactive.map(i => i.name), ["Dreamlike Lantern"]);
  assert.ok(awake.active.some(i => i.name === "Dreammaker"));

  const dreaming = R.attunement(ch, { inInsomnia: true });
  assert.equal(dreaming.inactive.length, 0);
  assert.equal(dreaming.active.length, 3);
});

// Juan, 2026-11-03: "no attunement require means it does not take a attunement slot."
// Solomon's Scarf is Dreamlike and says "Requires no Attunement" twice; the Dream Bag is the same
// shape; The First Thorn is permanently Soul Attuned and "requires no Attunement Slot". All three
// were costing a slot the moment anyone ticked the attuned square.
test("an item that needs no attunement costs no slot in either pool", () => {
  const ch = pc({ attuned: [
    { name: "Cloak", requiresAttunement: true },
    { name: "Solomon's Scarf", requiresAttunement: false, dream: "dreamlike" },
    { name: "The First Thorn", requiresAttunement: false },
    { name: "Free Lucid Thing", requiresAttunement: false, dream: "lucidlike" },
  ] });

  const awake = R.attunement(ch, { inInsomnia: false });
  assert.equal(awake.used, 1);                                   // only the Cloak is paid for
  assert.equal(awake.insomniaUsed, 0);                           // the free Dreamlike one is free
  assert.deepEqual(awake.free.map(i => i.name),
    ["Solomon's Scarf", "The First Thorn", "Free Lucid Thing"]);
  assert.equal(awake.over, 0);
  assert.equal(awake.insomniaOver, 0);

  // Free is about the SLOT, never about where the thing works: the Dreamlike scarf is still
  // suspended while awake, and still listed rather than lost.
  assert.deepEqual(awake.inactive.map(i => i.name), ["Solomon's Scarf"]);
  assert.ok(awake.active.some(i => i.name === "The First Thorn"));
  assert.ok(awake.active.some(i => i.name === "Free Lucid Thing"));
  assert.ok(!awake.active.some(i => i.name === "Solomon's Scarf"));

  const dreaming = R.attunement(ch, { inInsomnia: true });
  assert.equal(dreaming.insomniaUsed, 0);
  assert.equal(dreaming.inactive.length, 0);
  assert.ok(dreaming.active.some(i => i.name === "Solomon's Scarf"));
});

// The other half of the same ruling, and the reason `costsASlot` asks "is it explicitly false"
// rather than "is it truthy": the v1.5 fixtures and every sheet written before today record an
// attunement with NO requiresAttunement flag. Reading absence as "free" would have handed three
// slots back to all of them in silence.
test("a record that never wrote the flag down still costs a slot", () => {
  assert.equal(R.costsASlot({ name: "Legacy" }), true);
  assert.equal(R.costsASlot({ name: "Says yes", requiresAttunement: true }), true);
  assert.equal(R.costsASlot({ name: "Says no", requiresAttunement: false }), false);

  const legacy = pc({ attuned: [{ name: "A" }, { name: "B" }, { name: "C" }, { name: "D" }] });
  const att = R.attunement(legacy, { inInsomnia: false });
  assert.equal(att.used, 4);
  assert.equal(att.free.length, 0);
  assert.equal(att.over, 1);                                     // and it still reports the excess
});

// An item in a slot that needs no attunement has always been in force without the tick; the ruling
// must not have changed that, since it is what makes a free item usable at all.
test("a no-attunement item is in force from a slot without being ticked", () => {
  const ch = pc({ equipment: { shoulders: {
    name: "Solomon's Scarf", requiresAttunement: false, effects: [{ target: "ac", amount: 2 }] } } });
  const base = R.armorClass(pc({}));
  assert.equal(R.armorClass(ch), base + 2);
});

// ── CS-092: conditional effects ─────────────────────────────────────────
// 27 of the 127 Item Vault items carry a bonus that only applies sometimes — "under the sun",
// "while you carry no shield", "at half hit points or fewer". The sheet cannot evaluate any of
// those, so it does not try: an effect that names a condition starts disarmed and waits for a
// click. The whole mechanism is the `active` flag `contributions` has always honoured.
test("an effect with a condition is worth nothing until it is armed", () => {
  const base = R.armorClass(pc({}));
  const worn = e => pc({ equipment: { chest: { name: "Solar Scarf", effects: [e] } } });

  // Unconditional: counts the moment it is in a slot, exactly as before.
  assert.equal(R.armorClass(worn({ target: "ac", amount: 2 })), base + 2);

  // Conditional and not armed: nothing, anywhere.
  const waiting = worn({ target: "ac", amount: 2, when: "under the sun" });
  assert.equal(R.armorClass(waiting), base);
  assert.equal(R.modifierTotal(R.activeModifiers(waiting), "ac"), 0);
  assert.equal(R.contributions(R.activeModifiers(waiting), "ac").length, 0);

  // Armed: an ordinary effect, and the breakdown says WHY it is counting.
  const armed = worn({ target: "ac", amount: 2, when: "under the sun", on: true });
  assert.equal(R.armorClass(armed), base + 2);
  const [row] = R.contributions(R.activeModifiers(armed), "ac");
  assert.equal(row.amount, 2);
  assert.equal(row.reason, "Solar Scarf — under the sun");
});

test("a conditional effect obeys the item as well as its own switch", () => {
  const base = R.armorClass(pc({}));
  const fx = { target: "ac", amount: 2, when: "under the sun", on: true };

  // Armed, but the item is in the PACK — effects only count from a slot.
  const packed = pc({ carried: [{ name: "Solar Scarf", effects: [fx] }] });
  assert.equal(R.armorClass(packed), base);

  // Armed, worn, but Dreamlike and the bearer is awake.
  const dreaming = pc({ equipment: { chest: { name: "Solar Scarf", dream: "dreamlike", effects: [fx] } } });
  assert.equal(R.armorClass(dreaming), base);
  assert.equal(R.armorClass({ ...dreaming, inInsomnia: true }), base + 2);
});

test("conditionalEffects lists every condition with the address that toggles it", () => {
  const ch = pc({ equipment: {
    chest: { name: "Solar Scarf", effects: [
      { target: "ac", amount: 2 },                                   // not conditional
      { target: "saveDc", amount: 2, when: "under the sun" },        // waiting
    ] },
    hands: { name: "Gauntlet", effects: [{ target: "ac", amount: 2, when: "no shield", on: true }] },
  } });
  const list = R.conditionalEffects(ch);
  assert.deepEqual(list.map(c => c.when), ["under the sun", "no shield"]);
  // The unconditional effect is index 0, so the conditional one must report index 1 — getting this
  // wrong would toggle the wrong effect.
  assert.deepEqual(list.map(c => [c.where, c.fx]), [["slot:chest", 1], ["slot:hands", 0]]);
  assert.deepEqual(list.map(c => c.on), [false, true]);
  assert.deepEqual(list.map(c => c.live), [false, true]);
});

// ── CS-088: uses sized by a score ───────────────────────────────────────
// 19 items word a pool as "a number of times equal to your proficiency bonus". A count written
// out once goes stale at the next level, so it is derived the way an effect's amount is.
test("a feature's uses can be derived, and follow the score behind them", () => {
  const derived = { name: "Binding Verdict", uses: { from: "prof" }, used: 0 };
  assert.equal(R.featureUses(pc({ level: 1 }), derived), 2);
  assert.equal(R.featureUses(pc({ level: 5 }), derived), 3);
  assert.equal(R.featureUses(pc({ level: 13 }), derived), 5);

  // An ability, and a multiplier, exactly as an effect takes them.
  const cha = { name: "Blood for Power", uses: { from: "cha", times: 1 } };
  assert.equal(R.featureUses(pc({ abilities: { cha: 18 } }), cha), 4);
  const half = { name: "Half", uses: { from: "prof", times: 0.5 } };
  assert.equal(R.featureUses(pc({ level: 13 }), half), 2);          // 5 halved, rounded down

  // A plain number still means exactly itself.
  assert.equal(R.featureUses(pc({ level: 13 }), { uses: 3 }), 3);
  assert.equal(R.featureUses(pc({}), { uses: 0 }), 0);
  assert.equal(R.featureUses(pc({}), {}), 0);

  assert.equal(R.featureUsesLabel(derived), "your proficiency bonus");
  assert.equal(R.featureUsesLabel({ uses: 3 }), "");
});

test("a rest gives back a derived pool, same as a fixed one", () => {
  const ch = pc({ level: 13, features: [
    { id: "f1", name: "Binding Verdict", uses: { from: "prof" }, used: 4, reset: "l" },
  ] });
  const long = R.restPreview(ch, { kind: "long" });
  assert.ok(long.changes.some(c => c.label === "Features come back"));
  assert.equal(long.next.features[0].used, 0);

  // And a short rest still leaves a long-rest feature alone.
  assert.equal(R.restPreview(ch, { kind: "short" }).next.features, undefined);
});

// ── CS-104: a defence the item grants ───────────────────────────────────
// Sixteen items hand one out, the Steeldoor Harness alone granting four. Before this they were
// typed into the bar by hand — and left there when the armour came off, which is the half nobody
// remembers.
test("a defence an item grants arrives with it and leaves with it", () => {
  const harness = { name: "Steeldoor Harness", requiresAttunement: true, attuned: true,
    defences: [{ type: "fire", standing: "resistant" }, { type: "radiant", standing: "immune" }] };

  const worn = pc({ equipment: { chest: harness } });
  assert.equal(R.defence(worn, "fire").standing, "resistant");
  assert.equal(R.defence(worn, "radiant").standing, "immune");
  assert.deepEqual(R.defenceTypes(worn).map(t => t.id), ["fire", "radiant"]);

  // In the pack it grants nothing, exactly as its effects would not.
  const packed = pc({ carried: [harness] });
  assert.equal(R.defence(packed, "fire"), null);

  // Worn but NOT attuned, when the item says it needs to be.
  const unattuned = pc({ equipment: { chest: { ...harness, attuned: false } } });
  assert.equal(R.defence(unattuned, "fire"), null);

  // Dreamlike follows the plane, like everything else the item grants.
  const dreamt = pc({ equipment: { chest: { ...harness, dream: "dreamlike" } } });
  assert.equal(R.defence(dreamt, "fire"), null);
  assert.equal(R.defence({ ...dreamt, inInsomnia: true }, "fire").standing, "resistant");
});

test("an item's defence stacks with the character's own and never gets written onto them", () => {
  const ch = pc({
    defences: [{ id: "own", type: "fire", standing: "vulnerable", why: "a curse" }],
    equipment: { chest: { name: "Everflame Plate", defences: [{ type: "fire", standing: "resistant" }] } },
  });
  // Resistance and vulnerability on one type CANCEL — the 2026-10-29 ruling — and the item's
  // record takes part in that exactly as a typed one does.
  assert.equal(R.defence(ch, "fire").cancelled, true);

  // THE WRITE PATH IS THE DANGEROUS HALF. `ownDefenceRecords` is what every save uses, and it must
  // never hand back the item's record — written to the sheet it would outlive the armour.
  const own = R.ownDefenceRecords(ch);
  assert.deepEqual(own.map(r => r.id), ["own"]);
  assert.equal(R.defenceRecords(ch).length, 2);
  assert.ok(R.defenceRecords(ch).some(r => r.source === "item" && r.why === "Everflame Plate"));
});

// ── CS-096: the recharges that were missing ─────────────────────────────
test("a rest gives back only the rest-driven recharges", () => {
  const spent = (reset, extra = {}) => pc({ level: 5, features: [
    { id: "f", name: "F", uses: 2, used: 2, reset, ...extra } ] });

  for (const r of ["s", "l", "dawn", "dusk"]) {
    const opts = { kind: "long", dawn: r === "dawn", dusk: r === "dusk" };
    assert.ok(R.featureComesBack({ reset: r }, opts), `${r} should come back on a rest`);
  }
  // None of the new ones does — a long rest is not a week, and sleeping does not roll your d6.
  for (const r of ["session", "week", "cycle", "d6", "after"]) {
    assert.equal(R.featureComesBack({ reset: r }, { kind: "long", dawn: true, dusk: true }), false,
      `${r} must not come back on a rest`);
    assert.equal(R.restPreview(spent(r), { kind: "long", dawn: true, dusk: true }).next.features,
      undefined, `${r} must not be returned by the rest preview`);
  }
});

test("the DM's own button returns a week, a session or a Cycle — and only that one", () => {
  const ch = pc({ features: [
    { id: "a", name: "The Compact", uses: 1, used: 1, reset: "week" },
    { id: "b", name: "Orison", uses: 2, used: 2, reset: "session" },
    { id: "c", name: "Solar Storm", uses: 1, used: 1, reset: "cycle" },
    { id: "d", name: "Smite", uses: 1, used: 1, reset: "l" },
  ] });

  const week = R.timePasses(ch, "week");
  assert.deepEqual(week.features.map(f => f.name), ["The Compact"]);
  assert.deepEqual(week.next.features.map(f => f.used), [0, 2, 1, 1]);

  assert.deepEqual(R.timePasses(ch, "session").features.map(f => f.name), ["Orison"]);
  assert.deepEqual(R.timePasses(ch, "cycle").features.map(f => f.name), ["Solar Storm"]);

  // Nothing spent on that clock means nothing happens — and no `next` to apply.
  assert.deepEqual(R.timePasses(pc({}), "week").features, []);
  assert.deepEqual(R.timePasses(pc({}), "week").next, {});
});

test("Recharge 5–6 is rolled, not assumed", () => {
  const f = { name: "Ghost Step", uses: 1, used: 1, reset: "d6" };
  assert.equal(R.rollRecharge(f, 4).hit, false);
  assert.equal(R.rollRecharge(f, 4).next, null);
  assert.equal(R.rollRecharge(f, 5).hit, true);
  assert.deepEqual(R.rollRecharge(f, 6).next, { used: 0 });    // the whole feature, not one use
  // A weapon asking for 6 alone, or 4–6, is the same machinery.
  assert.equal(R.rollRecharge({ ...f, rechargeOn: 6 }, 5).hit, false);
  assert.equal(R.rollRecharge({ ...f, rechargeOn: 4 }, 4).hit, true);
});

test("every recharge says what it is, so no tooltip has to lie", () => {
  assert.match(R.featureResetSays({ reset: "l" }), /long rest/);
  assert.match(R.featureResetSays({ reset: "week" }), /once per week/);
  assert.match(R.featureResetSays({ reset: "d6" }), /Recharge 5/);
  // The one the sheet genuinely cannot do still tells the truth, in the entry's own words.
  assert.match(R.featureResetSays({ reset: "after", after: "12 hours" }), /after 12 hours/);
  assert.match(R.featureResetSays({ reset: "" }), /clear them yourself/);
});

// ── CS-108: armour that SETS the base AC ────────────────────────────────
test("armour can replace the base AC instead of adding to it", () => {
  const dex16 = { abilities: { dex: 16 } };                    // +3
  const armoured = spec => pc({ ...dex16, ac: 10,
    equipment: { chest: { name: "Sludgeveil Carapace", baseAc: spec } } });

  // "Your AC is 13 + your Dexterity modifier" — 16, not 10 + 13.
  assert.equal(R.armorClass(armoured({ base: 13, from: "dex" })), 16);
  // Flat plate ignores Dexterity entirely.
  assert.equal(R.armorClass(armoured({ base: 20 })), 20);
  // A cap on the ability, as medium armour has: 20 + min(3, 2).
  assert.equal(R.armorClass(armoured({ base: 20, from: "dex", cap: 2 })), 22);
  // Two abilities, which only Merigold's asks for: 12 + Int + Wis.
  const merigold = pc({ abilities: { int: 18, wis: 14 }, ac: 10,
    equipment: { chest: { name: "Merigold's Rainment", baseAc: { base: 12, from: "int", from2: "wis" } } } });
  assert.equal(R.armorClass(merigold), 12 + 4 + 2);

  // WHICHEVER IS HIGHER — the entry's own rule, and 5e's for Unarmored Defense.
  assert.equal(R.armorClass(pc({ ...dex16, ac: 18,
    equipment: { chest: { name: "Robe", baseAc: { base: 13, from: "dex" } } } })), 18);

  // A shield's +2 is a BONUS and lands on top of whichever base won.
  const withShield = pc({ ...dex16, ac: 10, equipment: {
    chest: { name: "Robe", baseAc: { base: 13, from: "dex" } },
    offHand: { name: "Shield", effects: [{ target: "ac", amount: 2 }] } } });
  assert.equal(R.armorClass(withShield), 18);

  // And it follows the item: in the pack, the typed number stands again.
  assert.equal(R.armorClass(pc({ ...dex16, ac: 10,
    carried: [{ name: "Robe", baseAc: { base: 13, from: "dex" } }] })), 10);
});

test("the AC tile can say what is setting the base", () => {
  const plain = pc({ ac: 15 });
  assert.equal(R.baseArmorClass(plain).from, "");
  assert.equal(R.baseArmorClass(plain).value, 15);

  const ch = pc({ abilities: { dex: 16 }, ac: 10,
    equipment: { chest: { name: "Century", baseAc: { base: 15, from: "dex" } } } });
  const b = R.baseArmorClass(ch);
  assert.equal(b.from, "Century");
  assert.equal(b.value, 18);
  assert.equal(b.where, "slot:chest");
});

// ── CS-087: a weapon whose dice grow with you ───────────────────────────
test("an attack can step by character level", () => {
  const a = { name: "Arcane-Assault Link", damage: "1d8", type: "force",
    steps: [{ at: 11, damage: "2d8" }, { at: 17, damage: "3d8" }] };

  assert.equal(R.attackAtLevel(pc({ level: 5 }), a).damage, "1d8");   // below the first step
  assert.equal(R.attackAtLevel(pc({ level: 11 }), a).damage, "2d8");  // exactly on it
  assert.equal(R.attackAtLevel(pc({ level: 13 }), a).damage, "2d8");
  assert.equal(R.attackAtLevel(pc({ level: 20 }), a).damage, "3d8");  // past the last

  // It says what is still coming, so the row need not send anyone to the note.
  assert.equal(R.attackAtLevel(pc({ level: 5 }), a).nextStep.at, 11);
  assert.equal(R.attackAtLevel(pc({ level: 20 }), a).nextStep, null);

  // A step may move the BONUS too — The Unheld's +2/+3/+4/+5 by band.
  const unheld = { name: "The Cuts", damage: "1d8", bonus: 2,
    steps: [{ at: 10, bonus: 3 }, { at: 15, bonus: 4 }, { at: 20, bonus: 5 }] };
  assert.equal(R.attackAtLevel(pc({ level: 12 }), unheld).bonus, 3);
  assert.equal(R.attackAtLevel(pc({ level: 12 }), unheld).damage, "1d8");  // untouched by the step

  // An attack with no steps is returned exactly as it was.
  const plain = { name: "Dagger", damage: "1d4" };
  assert.equal(R.attackAtLevel(pc({ level: 9 }), plain), plain);

  // A step may move the ENHANCEMENT instead, which lifts the damage as well as the to-hit —
  // Dreammaker's Soul Bonded says "to attack and damage" where The Unheld's Standing says only
  // "the attack BONUS". Both shapes have to be sayable, so a step can carry either.
  const dreammaker = { name: "Dreammaker", damage: "2d6", type: "radiant", proficient: true,
    steps: [{ at: 4, magic: 1 }, { at: 8, magic: 2 }, { at: 12, magic: 3 },
            { at: 16, magic: 4 }, { at: 20, magic: 5 }] };
  const at = lv => R.attackAtLevel(pc({ level: lv }), dreammaker);
  assert.equal(at(3).magic, undefined);          // below the first step it has none
  assert.equal(at(4).magic, 1);
  assert.equal(at(11).magic, 2);
  assert.equal(at(20).magic, 5);

  // And it reaches BOTH rolls, which is the whole difference from `bonus`.
  const ch16 = pc({ level: 16, abilities: { str: 16 } });
  const live = R.attackAtLevel(ch16, dreammaker);
  assert.equal(R.attackBonus(ch16, live).total, R.proficiencyBonus(16) + 4);
  assert.equal(R.groupExpr(R.damageGroups(ch16, live)[0]), "2d6+4");
  // The Unheld's stepped `bonus` still reaches only the to-hit.
  const cuts = R.attackAtLevel(pc({ level: 12 }), { name: "The Cuts", damage: "1d8", bonus: 2,
    steps: [{ at: 10, bonus: 3 }] });
  assert.equal(cuts.bonus, 3);
  assert.equal(cuts.magic, undefined);
});

// ── CS-021 / CS-025: an attack is made of parts ─────────────────────────
// The row used to be a number somebody worked out and a dice expression with their modifier
// already written into it. These are the tests that say it is arithmetic now — and, first of all,
// that nothing written the old way moved under its owner.
test("CS-021 — a legacy attack row behaves exactly as it did before", () => {
  const c = pc({ level: 8, abilities: { str: 18, dex: 14 } });
  const old = { name: "Etherium Dagger", bonus: 9, damage: "1d4+5", type: "piercing" };

  // The typed bonus is the WHOLE to-hit. No ability, no proficiency, nothing inferred.
  const hit = R.attackBonus(c, old);
  assert.equal(hit.total, 9);
  assert.equal(hit.parts.length, 1);
  assert.equal(hit.parts[0].reason, "Attack bonus");
  assert.equal(hit.legacy, true);

  // And the damage is rolled exactly as typed — the +5 inside it is not joined by a +4 for
  // Strength, which is the one way a migration could have hurt somebody.
  const g = R.damageGroups(c, old);
  assert.equal(g.length, 1);
  assert.equal(R.groupExpr(g[0]), "1d4+5");
  assert.equal(g[0].type, "piercing");
});

test("CS-021 — to-hit is ability, proficiency, enhancement and what is lifting every attack", () => {
  const c = pc({ level: 8, abilities: { str: 18, dex: 14 } });          // PB +3, STR +4
  const a = { name: "Vaultbrand Saber", ability: "str", proficient: true, magic: 2, damage: "1d8", type: "slashing" };

  const hit = R.attackBonus(c, a);
  assert.equal(hit.total, 4 + 3 + 2);
  assert.deepEqual(hit.parts.map(p => p.amount), [4, 3, 2]);
  assert.equal(hit.legacy, false);

  // The damage takes the ability and the enhancement, and nothing takes proficiency.
  assert.equal(R.groupExpr(R.damageGroups(c, a)[0]), "1d8+6");

  // `damageAbility: false` keeps the modifier on the to-hit only — an off-hand swing.
  assert.equal(R.groupExpr(R.damageGroups(c, { ...a, damageAbility: false })[0]), "1d8+2");

  // A round of Bless reaches it through the ordinary `attack` target, named in the breakdown.
  const blessed = { ...c, modifiers: [{ target: "attack", amount: 2, reason: "Bless", rounds: 3 }] };
  const lifted = R.attackBonus(blessed, a);
  assert.equal(lifted.total, 11);
  assert.ok(lifted.parts.some(p => p.reason === "Bless"));
});

test("CS-021 — finesse and Verum are resolved every time, never stored", () => {
  const strong = pc({ level: 5, abilities: { str: 18, dex: 12 } });
  const quick = pc({ level: 5, abilities: { str: 12, dex: 18 } });
  const a = { name: "Rapier", ability: "finesse", proficient: true, damage: "1d8" };

  // The same row, two characters, the better modifier each time.
  assert.equal(R.attackAbility(strong, a).id, "str");
  assert.equal(R.attackAbility(quick, a).id, "dex");
  assert.equal(R.attackBonus(strong, a).total, 4 + 3);
  assert.equal(R.attackBonus(quick, a).total, 4 + 3);

  // And it follows an ASI rather than going stale: move Dexterity past Strength and the row moves.
  const asi = pc({ level: 5, abilities: { str: 18, dex: 20 } });
  assert.equal(R.attackAbility(asi, a).id, "dex");
  assert.equal(R.attackBonus(asi, a).total, 5 + 3);

  // Verum is the highest of the six — what a seal rolls — and Dream is not among them.
  const seal = pc({ level: 5, abilities: { str: 10, dex: 10, cha: 18 }, dream: 20 });
  assert.equal(R.attackAbility(seal, { ability: "verum" }).mod, 4);
});

test("CS-025 — a weapon may answer to a NAMED pair, not only to Finesse", () => {
  // Dreammaker is an Aethkasar — in no weapon table — and Juan's ruling is Dexterity OR
  // Intelligence. `best:` says that without a second hard-coded special case.
  const bladed = { ability: "best:dex,int" };
  const quick = pc({ level: 8, abilities: { dex: 20, int: 12 } });
  const clever = pc({ level: 8, abilities: { dex: 12, int: 20 } });
  assert.equal(R.attackAbility(quick, bladed).id, "dex");
  assert.equal(R.attackAbility(clever, bladed).id, "int");
  assert.equal(R.attackAbility(quick, bladed).mod, 5);
  assert.equal(R.attackAbility(clever, bladed).mod, 5);
  // A tie goes to the one named first, so the label never flickers.
  assert.equal(R.attackAbility(pc({ abilities: { dex: 16, int: 16 } }), bladed).id, "dex");
  // It is read fresh, so an ASI moves it — the whole reason it is not stored as one ability.
  assert.equal(R.attackAbility(pc({ abilities: { dex: 16, int: 18 } }), bladed).id, "int");

  // Which forms are real, asked once so a note and the dialog's menu cannot disagree.
  assert.equal(R.isAttackAbility("best:dex,int"), true);
  assert.equal(R.isAttackAbility("finesse"), true);
  assert.equal(R.isAttackAbility(""), true);
  assert.equal(R.isAttackAbility("best:dex"), false);        // a pair needs two
  assert.equal(R.isAttackAbility("best:luck,int"), false);   // and both must be real
  assert.equal(R.isAttackAbility("luck"), false);
  // Junk resolves to no ability rather than to a wrong one.
  assert.equal(R.attackAbility(quick, { ability: "best:luck,fortune" }).id, "");
});

test("CS-021 — a linked weapon arms the row, and takes its enhancement with it", () => {
  const sword = { name: "Vaultbrand Saber", magical: true, requiresAttunement: true, attuned: true };
  const a = { name: "Vaultbrand Saber", item: "Vaultbrand Saber",
    ability: "str", proficient: true, magic: 2, damage: "1d8" };

  const held = pc({ level: 8, abilities: { str: 18 }, equipment: { mainHand: sword } });
  assert.equal(R.attackArmed(held, a), true);
  assert.equal(R.attackBonus(held, a).total, 4 + 3 + 2);
  assert.equal(R.groupExpr(R.damageGroups(held, a)[0]), "1d8+6");

  // In the pack: the row still rolls — this sheet referees nothing — but the sword's +2 is not in
  // it, on either roll, exactly as a ring in a pack adds no AC.
  const packed = pc({ level: 8, abilities: { str: 18 }, carried: [sword] });
  assert.equal(R.attackArmed(packed, a), false);
  assert.equal(R.attackBonus(packed, a).total, 4 + 3);
  assert.equal(R.groupExpr(R.damageGroups(packed, a)[0]), "1d8+4");

  // Held but not attuned, when the item says it must be: the same answer.
  const unattuned = pc({ level: 8, abilities: { str: 18 },
    equipment: { mainHand: { ...sword, attuned: false } } });
  assert.equal(R.attackArmed(unattuned, a), false);

  // A row naming an item the character does not have says so rather than pretending.
  assert.equal(R.attackItem(pc({}), a).missing, true);
  // And a row naming no item is always armed.
  assert.equal(R.attackArmed(pc({}), { name: "Unarmed", damage: "1d4" }), true);
});

test("CS-025 — riders are their own damage type, and the ability never reaches them", () => {
  const c = pc({ level: 8, abilities: { str: 18 } });
  const a = { name: "Everflame Glaive", ability: "str", proficient: true, magic: 1,
    damage: "1d10", type: "slashing",
    extra: [{ dice: "1d6", type: "fire", label: "Everflame" }, { dice: "2d4", type: "radiant" }] };

  const g = R.damageGroups(c, a);
  assert.equal(g.length, 3);
  // The weapon's own group carries Strength and the enhancement...
  assert.equal(R.groupExpr(g[0]), "1d10+5");
  assert.equal(g[0].type, "slashing");
  // ...and the riders carry neither. A +1d6 of fire is not lifted by your Strength.
  assert.equal(R.groupExpr(g[1]), "1d6");
  assert.equal(g[1].type, "fire");
  assert.equal(R.groupExpr(g[2]), "2d4");
  assert.equal(g[2].type, "radiant");

  // What the row prints.
  assert.equal(R.damageSays(c, a), "1d10+5 slashing · 1d6 fire · 2d4 radiant");

  // A rider with no dice is not a rider.
  assert.equal(R.damageGroups(c, { ...a, extra: [{ type: "fire" }] }).length, 1);
});

test("CS-025 — a rider with a condition stays OUT until it is asked for", () => {
  const c = pc({ level: 8, abilities: { dex: 18 } });
  // Black Raze: 6d6 only when you attacked with advantage.
  const a = { name: "Black Raze", ability: "finesse", proficient: true, magic: 3,
    damage: "1d4", type: "piercing",
    extra: [{ dice: "6d6", type: "piercing", label: "Shadow Strike", when: "you attacked with advantage" }] };

  // 🔴 The whole point: by default it is not there. A rider you forgot to switch off is a lie
  // about every attack after it.
  const bare = R.damageGroups(c, a);
  assert.equal(bare.length, 1);
  assert.equal(R.damageSays(c, a), "1d4+7 piercing");

  // Asked for by key, it joins — as its own group, its own type, no ability modifier on it.
  const withIt = R.damageGroups(c, a, { armed: ["x0"] });
  assert.equal(withIt.length, 2);
  assert.equal(R.groupExpr(withIt[1]), "6d6");
  assert.equal(withIt[1].why.length, 0);

  // The sheet says what is waiting, so the row can offer it without re-reading the note.
  assert.deepEqual(R.conditionalRiders(a).map(r => [r.key, r.dice, r.when]),
    [["x0", "6d6", "you attacked with advantage"]]);

  // An UNconditional rider is unaffected by any of this — it is simply always there.
  const bow = { name: "Hailfrost", ability: "dex", proficient: true, damage: "1d8", type: "piercing",
    extra: [{ dice: "2d6", type: "cold" }] };
  assert.equal(R.damageGroups(c, bow).length, 2);
  assert.equal(R.conditionalRiders(bow).length, 0);
  // And arming a key that names nothing changes nothing.
  assert.equal(R.damageGroups(c, bow, { armed: ["x9"] }).length, 2);
});

test("CS-025 — a versatile weapon is one row with two modes", () => {
  const c = pc({ level: 8, abilities: { str: 18 } });
  const a = { name: "Battleaxe", ability: "str", proficient: true, damage: "1d8",
    versatile: "1d10", versatileName: "Two-handed", type: "slashing" };

  assert.equal(R.groupExpr(R.damageGroups(c, a)[0]), "1d8+4");
  assert.equal(R.groupExpr(R.damageGroups(c, a, { versatile: true })[0]), "1d10+4");
  // The mode is named on the group, so the roll can say which one it was.
  assert.equal(R.damageGroups(c, a, { versatile: true })[0].label, "Two-handed");
  // Asking for a mode a weapon does not have falls back to its own dice rather than to nothing.
  assert.equal(R.groupExpr(R.damageGroups(c, { ...a, versatile: "" }, { versatile: true })[0]), "1d8+4");
});

test("CS-090 holds on the new row — a spell attack is its own target", () => {
  const tome = { name: "Tome of Salem", effects: [
    { target: "spellAttack", amount: 4 }, { target: "spellDamage", amount: 2 }] };
  const c = pc({ level: 8, abilities: { int: 18 }, equipment: { mainHand: tome } });

  const bolt = { name: "Chill Touch", ability: "int", proficient: true, spell: true, damage: "1d8", type: "necrotic" };
  const bow = { name: "Shortbow", ability: "dex", proficient: true, damage: "1d6", type: "piercing" };

  // The tome reaches the spell attack...
  assert.equal(R.attackBonus(c, bolt).total, 4 + 3 + 4);
  assert.equal(R.groupExpr(R.damageGroups(c, bolt)[0]), "1d8+6");   // Int +4, spellDamage +2
  // ...and not the bow, which is the half of CS-090 that was wrong in both directions.
  assert.equal(R.attackBonus(c, bow).total, R.abilityModifier(c, "dex") + 3);

  // A general `attack` effect still reaches both, because `attack` means every attack.
  const banner = pc({ level: 8, abilities: { int: 18, dex: 14 },
    equipment: { mainHand: tome, offHand: { name: "Banner", effects: [{ target: "attack", amount: 1 }] } } });
  assert.equal(R.attackBonus(banner, bolt).total, 4 + 3 + 4 + 1);
  assert.equal(R.attackBonus(banner, bow).total, 2 + 3 + 1);
});

test("CS-021 — a stepped weapon's growth still lands, and the engine reads the step", () => {
  const c = pc({ level: 11, abilities: { str: 18 } });
  const a = R.attackAtLevel(c, { name: "Arcane-Assault Link", ability: "str", proficient: true,
    damage: "1d8", type: "force", steps: [{ at: 11, damage: "2d8" }, { at: 17, damage: "3d8" }] });
  assert.equal(R.groupExpr(R.damageGroups(c, a)[0]), "2d8+4");
  assert.equal(R.attackBonus(c, a).total, 4 + 4);                   // PB at 11 is +4
});

// ── CS-097: a critical range ────────────────────────────────────────────
test("a critical range is an ordinary effect, so it derives and it switches", () => {
  assert.equal(R.critRange(pc({})), 20);

  // Black Raze: crits on 18-20.
  const raze = pc({ equipment: { mainHand: { name: "Black Raze",
    effects: [{ target: "crit", amount: 2 }] } } });
  assert.equal(R.critRange(raze), 18);

  // Two sources stack, as two bonuses to anything else would.
  const both = pc({ equipment: {
    mainHand: { name: "Black Raze", effects: [{ target: "crit", amount: 2 }] },
    offHand: { name: "Nocturne", effects: [{ target: "crit", amount: 1 }] } } });
  assert.equal(R.critRange(both), 17);

  // ⭐ And it inherits `when` for free — Spiral Fang's 15-20 lasts a minute, so it waits.
  const fang = e => pc({ equipment: { mainHand: { name: "Spiral Fang", effects: [e] } } });
  assert.equal(R.critRange(fang({ target: "crit", amount: 5, when: "Infinity Drive" })), 20);
  assert.equal(R.critRange(fang({ target: "crit", amount: 5, when: "Infinity Drive", on: true })), 15);

  // The floor is a guard against a runaway build, not a rule anything in the vault reaches.
  assert.equal(R.critRange(pc({ modifiers: [{ target: "crit", amount: 40, active: true }] })), R.CRIT_FLOOR);
});

// ── An item's features on the Combat tab ────────────────────────────────
test("a feature's cost is stated if the note says so, and read from its words if not", () => {
  // The field always wins: it is a statement, where the prose is a reading.
  assert.equal(R.featureCost({ cost: "reaction", text: "Passive. Nothing at all." }), "reaction");
  // A cost the engine has no row for is not a cost.
  assert.equal(R.featureCost({ cost: "interrupt", text: "As an action, swing." }), "action");

  assert.equal(R.featureCost({ text: "Passive. +3 to attack rolls." }), "passive");
  assert.equal(R.featureCost({ text: "Bonus action, speaking the command word." }), "bonus");
  assert.equal(R.featureCost({ text: "Once per long rest, as a reaction when hit." }), "reaction");
  assert.equal(R.featureCost({ text: "Three per dawn, as an Action." }), "action");
  assert.equal(R.featureCost({ text: "GRAND ACTION, once per long rest, over two turns." }), "grand");
  assert.equal(R.featureCost({ text: "Nothing here names a cost." }), "");

  // ⭐ The ordering is the whole trick: "as a bonus action" contains the word "action", so a naive
  // ladder would call every bonus action an Action and quietly cost the player their turn.
  assert.equal(R.featureCost({ text: "As a bonus action, take the Attack action." }), "bonus");
});

test("the Combat tab takes an item's doings and leaves its passives behind", () => {
  const ch = pc({ level: 13, features: [
    { name: "Keen Edge", source: "item", text: "Passive. Crits on 18-20." },
    { name: "Cursed Warning", source: "item", text: "Proficiency bonus per long rest, as an Action.",
      uses: { from: "prof" }, reset: "l" },
    { name: "Perfect Grace", source: "item", text: "Once per long rest, for 1 minute: walk on water.",
      uses: 1, reset: "l" },
    { name: "Centripetal Core", source: "item", text: "Passive. Immune to fall damage. Once per short rest you may leap.",
      uses: 1, reset: "s" },
    { name: "Second Wind", source: "class", text: "Bonus action, regain hit points." },
  ] });
  const got = R.itemActions(ch);
  assert.deepEqual(got.map(f => f.name),
    ["Cursed Warning", "Perfect Grace", "Centripetal Core"]);

  // It names the cost it could read, and stays silent where it could not.
  assert.equal(got[0].cost, "action");
  assert.equal(got[1].cost, "");           // "Once per long rest" says when, never what it costs
  // 📐 Passive AND charged: kept for the charges, but NOT labelled with a cost it does not have.
  assert.equal(got[2].cost, "");

  // The index is the point — these pips must fire the Character tab's own handler.
  assert.equal(ch.features[got[0].i].name, "Cursed Warning");
  // And the pool is the real one, derived and all: proficiency at level 13 is 5.
  assert.equal(got[0].pool, 5);

  // A class feature is not gear, however much it looks like an action.
  assert.ok(!got.some(f => f.name === "Second Wind"));
  // A sheet with no items shows nothing rather than an empty card.
  assert.deepEqual(R.itemActions(pc({})), []);
});

// The tile a player actually reads. A bare 20 is ONE number, not a range: "20–20" would be the
// sheet telling a lie about having been upgraded.
test("the critical range says 20 bare, and a window once anything widens it", () => {
  assert.equal(R.critRangeSays(pc({})), "20");
  const wider = n => R.critRangeSays(pc({ modifiers: [{ target: "crit", amount: n, active: true }] }));
  assert.equal(wider(1), "19–20");
  assert.equal(wider(2), "18–20");
  assert.equal(wider(6), "14–20");
  // A NARROWING effect cannot push it past 20 and start reading backwards.
  assert.equal(wider(-3), "20");
});

test("a Lucidlike item's effects do not stop when its bearer wakes up", () => {
  const worn = (slot, item) => pc({ equipment: { [slot]: item } });
  const lucid = { name: "Dreammaker", dream: "lucidlike", effects: [{ target: "ac", amount: 2 }] };
  const dreamy = { name: "Lantern", dream: "dreamlike", effects: [{ target: "ac", amount: 2 }] };

  assert.equal(R.itemIsActive({ inInsomnia: false }, lucid, "slot:mainHand"), true);
  assert.equal(R.itemIsActive({ inInsomnia: true }, lucid, "slot:mainHand"), true);
  assert.equal(R.itemIsActive({ inInsomnia: false }, dreamy, "slot:neck"), false);
  assert.equal(R.itemIsActive({ inInsomnia: true }, dreamy, "slot:neck"), true);

  // And it reaches the totals awake: the Lucidlike +2 is on the AC in both planes, while the
  // Dreamlike one is only there while dreaming.
  const base = R.armorClass(pc({}));
  const l = worn("mainHand", lucid), d = worn("neck", dreamy);
  assert.equal(R.armorClass({ ...l, inInsomnia: false }), base + 2);
  assert.equal(R.armorClass({ ...l, inInsomnia: true }), base + 2);
  assert.equal(R.armorClass({ ...d, inInsomnia: false }), base);
  assert.equal(R.armorClass({ ...d, inInsomnia: true }), base + 2);
});

test("an item saved under the retired insomniaOnly boolean still reads as Dreamlike", () => {
  // Eight live sheets carry that flag, and it meant exactly one of the three kinds. Nothing on an
  // old sheet may move until somebody marks a specific item Lucidlike by hand.
  const old = { name: "Old Lantern", insomniaOnly: true };
  assert.equal(R.itemDream(old), "dreamlike");
  assert.equal(R.isDreamlike(old), true);
  assert.equal(R.isLucidlike(old), false);
  assert.equal(R.itemIsActive({ inInsomnia: false }, old, "slot:neck"), false);

  // An explicit axis always wins over the legacy boolean, however they disagree.
  assert.equal(R.itemDream({ dream: "lucidlike", insomniaOnly: true }), "lucidlike");
  assert.equal(R.itemDream({ name: "Plain" }), "");
  assert.equal(R.itemDream({ dream: "nonsense" }), "");
});

// ── CS-089: a rest restores ANY feature that says how it recharges ──────
// It used to restore only class resources — ids beginning `cls:` or `res:` — so every feature read
// out of an item's vault entry had to be cleared by hand, forever.
test("CS-089 — a rest gives back an item feature's uses, not only a class resource's", () => {
  const feats = [
    { id: "cls:Fighter:Second Wind", name: "Second Wind", uses: 1, used: 1, reset: "s" },
    { id: "item:dreammaker:dawnbreak", name: "Dawnbreak", source: "item", uses: 1, used: 1, reset: "s" },
    { id: "item:silksong:dance", name: "Dance of the Silken Fang", source: "item", uses: 1, used: 1, reset: "l" },
    { id: "item:tome:compact", name: "The Compact", source: "item", uses: 1, used: 1, reset: "" },
    { id: "own-1", name: "Something I typed in", uses: 2, used: 2, reset: "dawn" },
  ];
  const ch = pc({ features: feats, hp: 10, maxHp: 40 });
  const backAfter = (opts) => {
    const next = R.restPreview(ch, opts).next.features;
    return (next || feats).filter(f => (f.used || 0) === 0).map(f => f.name);
  };

  // A short rest: the two that say "short", and nothing else.
  assert.deepEqual(backAfter({ kind: "short" }), ["Second Wind", "Dawnbreak"]);

  // A long rest includes a short one, so it also brings back the long-rest feature.
  assert.deepEqual(backAfter({ kind: "long" }),
    ["Second Wind", "Dawnbreak", "Dance of the Silken Fang"]);

  // Dawn only counts when the rest actually carried them through it.
  assert.ok(!backAfter({ kind: "long" }).includes("Something I typed in"));
  assert.ok(backAfter({ kind: "long", dawn: true }).includes("Something I typed in"));

  // A feature whose rule is written nowhere is LEFT ALONE rather than guessed at — the same
  // bargain the item charges make.
  for (const o of [{ kind: "short" }, { kind: "long" }, { kind: "long", dawn: true, dusk: true }])
    assert.ok(!backAfter(o).includes("The Compact"));
});

test("CS-089 — featureComesBack reads the vocabulary and refuses anything else", () => {
  const on = (reset, opts) => R.featureComesBack({ reset }, opts);
  assert.equal(on("s", { kind: "short" }), true);
  assert.equal(on("s", { kind: "long" }), true);
  assert.equal(on("l", { kind: "short" }), false);
  assert.equal(on("l", { kind: "long" }), true);
  assert.equal(on("dawn", { kind: "long" }), false);
  assert.equal(on("dawn", { kind: "long", dawn: true }), true);
  assert.equal(on("dusk", { kind: "long", dusk: true }), true);
  assert.equal(on("", { kind: "long", dawn: true, dusk: true }), false);
  assert.equal(on("weekly", { kind: "long", dawn: true }), false);   // CS-096, not built yet
  assert.equal(R.featureComesBack(null, { kind: "long" }), false);
});

// ── CS-090: a spell attack is its own target ────────────────────────────
// Tome of Salem grants +4 "to spell attacks"; before this it lifted every weapon swing and never
// reached the spell attack at all — wrong in both directions at once.
test("CS-090 — spellAttack reaches the spell attack and nothing else", () => {
  const worn = fx => ({ ...R.blankCharacter(), level: 5, ac: 10,
    abilities: { ...R.blankCharacter().abilities, int: 16 },
    equipment: { mainHand: { name: "Tome of Salem", effects: fx } } });

  const bare = worn([]);
  const base = R.spellAttackBonus(bare, "int");         // proficiency + Intelligence
  assert.equal(base, R.proficiencyBonus(5) + R.abilityModifier(bare, "int"));

  // The spell-specific target lifts the spell attack...
  const tome = worn([{ target: "spellAttack", amount: 4 }]);
  assert.equal(R.spellAttackBonus(tome, "int"), base + 4);
  // ...and leaves every ordinary attack and damage roll exactly where they were.
  assert.equal(R.modifierTotal(R.activeModifiers(tome), "attack"), 0);
  assert.equal(R.modifierTotal(R.activeModifiers(tome), "damage"), 0);

  // And the general target still does NOT reach a spell attack, which is the other half of the bug.
  const blade = worn([{ target: "attack", amount: 4 }]);
  assert.equal(R.spellAttackBonus(blade, "int"), base);
  assert.equal(R.modifierTotal(R.activeModifiers(blade), "attack"), 4);

  // It is offerable, so a note can ask for it, and it is a real contribution with the item's name.
  assert.ok(R.MOD_TARGET_IDS.includes("spellAttack"));
  assert.deepEqual(R.contributions(R.activeModifiers(tome), "spellAttack").map(c => c.reason),
    ["Tome of Salem"]);

  assert.ok(R.MOD_TARGET_IDS.includes("spellDamage"));
});

test("CS-090 — a spell has no damage until somebody says which dice are damage", () => {
  // Nothing infers it: not one SRD spell carries the `roll` field the parser would have read, and
  // half the dice in a spell's text are healing or duration. So the record starts empty and says so.
  const fresh = R.spellRecord({ name: "Fireball", level: 3 });
  assert.equal(fresh.damage, "");
  assert.equal(fresh.damageType, "");
  assert.equal(R.spellDamageOf(fresh), "");

  // A spell saved before this field existed answers the same as one simply not told yet.
  assert.equal(R.spellDamageOf({ name: "Old Spell" }), "");
  assert.equal(R.spellDamageOf({ name: "Fireball", damage: " 8d6 " }), "8d6");

  // The bonus is the character's, and reaches nothing else.
  const ch = { ...R.blankCharacter(), ac: 10,
    equipment: { mainHand: { name: "Tome of Salem",
      effects: [{ target: "spellDamage", amount: 4 }] } } };
  assert.equal(R.spellDamageBonus(ch), 4);
  assert.equal(R.modifierTotal(R.activeModifiers(ch), "damage"), 0);
  assert.equal(R.modifierTotal(R.activeModifiers(ch), "attack"), 0);
  assert.equal(R.spellAttackBonus(ch, "int"), R.proficiencyBonus(ch.level) + R.abilityModifier(ch, "int"));
  assert.equal(R.spellDamageBonus(R.blankCharacter()), 0);
});

test("CS-090 — a Dreamlike tome lifts no spell attack while its bearer is awake", () => {
  // The spell attack now reads item effects, so it inherits the dream axis too — worth pinning,
  // because it is the first number outside the equipment code to depend on where you are standing.
  const ch = { ...R.blankCharacter(), level: 5,
    equipment: { mainHand: { name: "Dreamt Tome", dream: "dreamlike",
      effects: [{ target: "spellAttack", amount: 4 }] } } };
  const base = R.proficiencyBonus(5) + R.abilityModifier(ch, "int");
  assert.equal(R.spellAttackBonus({ ...ch, inInsomnia: false }, "int"), base);
  assert.equal(R.spellAttackBonus({ ...ch, inInsomnia: true }, "int"), base + 4);
});

// ── Corruption, the third axis ──────────────────────────────────────────
// It was a field on the blank sheet that nothing read, showed or changed.
test("Corruption is a score, a Nature owed at five, and a save modifier off the other two axes", () => {
  const clean = pc({});
  assert.equal(R.corruptionScore(clean), 0);
  assert.equal(R.corruptionNature(clean), "");
  assert.equal(R.corruptionNatureDue(clean), false);
  assert.deepEqual(R.corruptionInForce(clean), []);

  // The score is clamped to the ladder the ruleset actually documents.
  assert.equal(R.corruptionScore(pc({ corruption: 99 })), R.CORRUPTION_MAX);
  assert.equal(R.corruptionScore(pc({ corruption: -4 })), 0);

  // A Nature is owed at five and not before, and only the two the ruleset names are accepted.
  assert.equal(R.corruptionNatureDue(pc({ corruption: 4 })), false);
  assert.equal(R.corruptionNatureDue(pc({ corruption: 5 })), true);
  assert.equal(R.corruptionNatureDue(pc({ corruption: 5, corruptionNature: "demon" })), false);
  assert.equal(R.corruptionNature(pc({ corruptionNature: "seraph" })), "");

  // What is IN FORCE is every threshold at or below the score — six rows at six, not a ten-row table.
  const six = pc({ corruption: 6, corruptionNature: "nightmare" });
  const force = R.corruptionInForce(six);
  assert.equal(force.length, 6);
  assert.equal(force[5].score, 6);
  assert.match(force[5].nature, /consume dreams/);
  assert.equal(force[5].natureName, "Nightmare");

  // Below a chosen Nature the rows carry no nature text — they are foreshadowing, says the ruleset.
  assert.equal(R.corruptionInForce(pc({ corruption: 3 }))[0].nature, "");

  // The save modifier is Honor and Morality, never Corruption's own score (HB-024).
  const axes = pc({ corruption: 9, honor: { order: 6, chaos: 2 }, morality: { good: 1, evil: 4 } });
  assert.equal(R.corruptionSaveBonus(axes), Math.floor(((1 - 4) + (6 - 2)) / 2));
  assert.equal(R.corruptionSaveBonus(pc({ corruption: 10 })), 0);
});

// ── 6. Level authority and allocations ──────────────────────────────────
// "Character level 4->5 granted by DM creates two allocations (one Honor, one Morality); a
//  player-triggered or duplicated request creates none."
test("fixture 6 — one DM-granted level issues exactly one Honor and one Morality allocation", () => {
  assert.deepEqual(R.levelAllocations(4, 5), { honor: 1, morality: 1, levels: 1 });

  // A duplicate request moves nothing.
  assert.deepEqual(R.levelAllocations(5, 5), { honor: 0, morality: 0, levels: 0 });
  // A rollback never issues allocations either.
  assert.deepEqual(R.levelAllocations(5, 4), { honor: 0, morality: 0, levels: 0 });
  // Two levels at once issue two of each, regardless of how they split across classes.
  assert.deepEqual(R.levelAllocations(4, 6), { honor: 2, morality: 2, levels: 2 });
});

// ── 7. Paralyzed — Force Through ────────────────────────────────────────
// "cost +1 normal Exhaustion; can act until end of turn; paralysis resumes if underlying cause
//  remains. Dream Exhaustion is unchanged."
test("fixture 7 — Force Through costs physical Exhaustion and leaves Dream Exhaustion alone", () => {
  const ch = pc({ exhaustion: 1, dreamExhaustion: 3 });
  const out = R.forceThrough(ch);
  assert.equal(out.exhaustion, 2);
  assert.equal(out.dreamExhaustion, 3);
  assert.equal(out.suppressedUntilEndOfTurn, true);
  assert.equal(out.saveThisTurn, false);

  // The campaign Stunned is not 5e stunned: an Action OR a Bonus Action, and only one attack.
  assert.deepEqual(R.CONDITIONS["stunned"].allowances,
    { speedHalved: true, reactions: false, actionOrBonusNotBoth: true, maxAttacks: 1 });
});

// ── 8. Bound is two conditions ──────────────────────────────────────────
// "`Bound — Term` and `Bound — Proximity` may coexist under different IDs without merging effects."
test("fixture 8 — the two Bound conditions keep separate ids and names", () => {
  const term = R.CONDITIONS["bound.term"], prox = R.CONDITIONS["bound.proximity"];
  assert.notEqual(term.id, prox.id);
  assert.notEqual(term.name, prox.name);
  assert.match(term.name, /Term$/);
  assert.match(prox.name, /Proximity$/);
  // There is deliberately no bare "bound": an effect that says only Bound no longer resolves.
  assert.equal(R.CONDITIONS["bound"], undefined);
});

// ── 9. Pair Action ──────────────────────────────────────────────────────
// "PB_A=4, PB_B=3, highest eligible mod +2 => DC 17."
test("fixture 9 — Pair Action DC uses both PBs and the higher modifier once", () => {
  assert.equal(R.pairActionDC(4, 3, 2, 1), 17);
  // The higher is selected, never the sum: swapping the two must not change the DC.
  assert.equal(R.pairActionDC(4, 3, 1, 2), 17);
  assert.notEqual(R.pairActionDC(4, 3, 2, 1), 8 + 4 + 3 + 2 + 1);
});

// ── 10. Fate Die — Rolling With Emphasis ────────────────────────────────
// "(a) 3 vs 17 and 4 vs 16 both tie and reroll both dice; (b) 1 vs 20 selects 20 (distances 9 vs 10);
//  (c) the DM grants two Fate uses and a player can spend one, leaving one; (e) no player can grant
//  themselves charges or trigger automatic recovery."
test("fixture 10 — Emphasis keeps the face farthest from 10 and rerolls ties", () => {
  // (a) equidistant pairs tie
  assert.equal(R.emphasisPick(3, 17).tie, true);
  assert.equal(R.emphasisPick(4, 16).tie, true);
  assert.equal(R.emphasisPick(3, 17).pick, null);

  // (b) 1 vs 20 selects 20 — distances 9 and 10
  const r = R.emphasisPick(1, 20);
  assert.equal(r.tie, false);
  assert.equal(r.pick, 20);
  assert.deepEqual(r.distances, [9, 10]);

  // Selection is on the natural faces, so a low roll can beat a high one: 1 is farther than 15.
  assert.equal(R.emphasisPick(1, 15).pick, 1);

  // A tie rerolls BOTH dice, and the log keeps the pair that tied.
  const seq = [0.1, 0.8, 0.0, 0.95];            // -> 3, 17 (tie), then 1, 20
  let i = 0;
  const out = R.rollEmphasis(() => seq[i++]);
  assert.equal(out.rerolls, 1);
  assert.equal(out.pick, 20);
  assert.equal(out.pairs.length, 2);
  assert.deepEqual(out.pairs[0].dice, [3, 17]);
  assert.equal(out.pairs[0].tie, true);
  assert.deepEqual(out.pairs[1].dice, [1, 20]);

  // (c) and (e): a balance of two can pay; a balance of zero cannot, and nothing here restores one.
  assert.equal(R.canSpendFate(pc({ fate: 2 })), true);
  assert.equal(R.canSpendFate(pc({ fate: 0 })), false);
  assert.equal(typeof R.restoreFate, "undefined");
});

// ── 11. Star Force ──────────────────────────────────────────────────────
// "Dream 18 does nothing by itself; DM epiphany transitions to Imaginari 18 with no score cap.
//  Wish Embers are computed from logged distinct prior unlocks, then confirmed."
test("fixture 11 — Dream 18 is eligibility only, never the transition", () => {
  const ch = pc({ abilities: { dream: 18 } });
  assert.equal(R.starForceEligible(ch), true);

  const idle = R.starForceTransition(ch);
  assert.equal(idle.transitioned, false);
  assert.match(idle.reason, /epiphany/i);

  const done = R.starForceTransition(ch, { dmEpiphany: true });
  assert.equal(done.transitioned, true);
  assert.equal(done.imaginari, 18);
  assert.equal(done.capRemoved, true);

  assert.equal(R.starForceEligible(pc({ abilities: { dream: 17 } })), false);

  // 3 x attained Grimm stages + distinct known + distinct mastered at Tier III.
  assert.equal(R.wishEmbers({ grimmStagesAttained: 4, knownCognitions: 12, masteredTierIII: 3 }), 27);
  assert.equal(R.wishEmbers(), 0);
});

// ── Dream Exhaustion acceptance tests ───────────────────────────────────
// Reworked 2026-11-18 to Juan's own ladder. The spec's nine cases, §C2:
//  (a) -3 on a WAKING roll as well as a dream roll; (b) level 3 cannot spend inspiration;
//  (c) level 4 Dream Saving Throws roll with disadvantage; (d) level 5 Alter check and CogST omit
//  the Dream modifier; (e) a dream-free long rest drops 3->2, a dream-walking one does not, and
//  5->4 does NOT happen on rest alone; (f) +2 at level 5 lands on 6, not 7; (g) unconscious at 6
//  prompts `d20 - 6 + highest ability` vs DC 22 and a failure adds one Fracture; (h) the third
//  Fracture needs DM resolution; (i) a stored 8 loads as 6.
test("Dream Exhaustion: 0-6, unconditional penalty, gated recovery", () => {
  // (a) the penalty is no longer location-gated — it applies awake too (DE-03)
  assert.equal(R.dreamRollPenalty(3, true), -3);
  assert.equal(R.dreamRollPenalty(3, false), -3, "awake is not a discount any more");

  // the penalty deepens every level, all the way to -6
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(lv => R.dreamExhaustion(lv).penalty),
    [0, -1, -2, -3, -4, -5, -6]);

  // (b) level 3 bars inspiration; level 2 does not
  assert.equal(R.dreamExhaustion(3).noInspiration, true);
  assert.equal(R.dreamExhaustion(2).noInspiration, undefined);

  // (c) level 4 brings disadvantage on Dream Saving Throws
  assert.equal(R.dreamExhaustion(4).dreamSaveDisadvantage, true);
  assert.equal(R.dreamExhaustion(3).dreamSaveDisadvantage, undefined);

  // cumulative: at 6 everything below is still true
  const six = R.dreamExhaustion(6);
  assert.equal(six.noInspiration, true);
  assert.equal(six.dreamSaveDisadvantage, true);
  assert.equal(six.noDreamModifier, true);
  assert.equal(six.hollowingSave, true);
  assert.equal(six.effects.length, 6);

  // (e) a long rest WITHOUT Dream Walking drops 3 -> 2; one that included it changes nothing
  const ch = pc({ dreamExhaustion: 3, hp: 1, maxHp: 40 });
  assert.equal(R.restPreview(ch, { kind: "long", dreamWalked: false }).next.dreamExhaustion, 2);
  assert.equal(R.restPreview(ch, { kind: "long", dreamWalked: true }).next.dreamExhaustion, undefined);
  // a short rest never touches this track
  assert.equal(R.restPreview(ch, { kind: "short" }).next.dreamExhaustion, undefined);

  // ...and rest reaches no further than the floor: 5 and 6 do not come off by sleeping (DE-02)
  for (const lv of [5, 6]) {
    const stuck = pc({ dreamExhaustion: lv, hp: 1, maxHp: 40 });
    const p = R.restPreview(stuck, { kind: "long", dreamWalked: false });
    assert.equal(p.next.dreamExhaustion, undefined, `level ${lv} must not come off with rest`);
    const said = p.changes.find(c => c.label === "Dream Exhaustion");
    assert.ok(/does not come off with rest/.test(said.detail),
      "the preview has to say why nothing happened");
  }
  // 4 is the last one sleep reaches
  assert.equal(R.restPreview(pc({ dreamExhaustion: 4, hp: 1, maxHp: 40 }),
    { kind: "long", dreamWalked: false }).next.dreamExhaustion, 3);

  // (f) and (i) the track caps at 6 — extra levels are lost, and a stored 7 or 8 clamps
  assert.equal(R.dreamExhaustion(0).penalty, 0);
  assert.equal(R.dreamExhaustion(99).level, 6);
  assert.equal(R.DREAM_EXHAUSTION_MAX, 6);
  assert.equal(R.normalizeDreamExhaustion(8), 6);
  assert.equal(R.normalizeDreamExhaustion(7), 6);
  assert.equal(R.normalizeDreamExhaustion(2), 2);
  assert.equal(R.normalizeDreamExhaustion(-3), 0);
  assert.equal(R.dreamExhaustionWasMigrated(8), true);
  assert.equal(R.dreamExhaustionWasMigrated(6), false);
});

test("Duality (3) holds inspiration but cannot spend it", () => {
  const dice = [{ id: "a", die: "d6", rounds: null, active: true },
                { id: "b", die: "d8", rounds: 2, active: true }];
  const ok = pc({ dreamExhaustion: 2, inspiration: dice });
  const barred = pc({ dreamExhaustion: 3, inspiration: dice });

  assert.equal(R.inspirationBarred(ok), false);
  assert.equal(R.inspirationBarred(barred), true);
  // still HELD — the dice stay on the sheet, which is what the rule says
  assert.equal(R.inspirationHeld(barred).length, 2);
  // but nothing is spendable, and nothing is next
  assert.equal(R.inspirationSpendable(barred).length, 0);
  assert.equal(R.inspirationNext(barred, "d6"), null);
  assert.equal(R.inspirationNext(ok, "d6").id, "a");
});

test("Identity Drift (5) denies the Dream modifier everywhere it was added", () => {
  const abilities = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 18, dream: 18 };
  const clear = pc({ dreamExhaustion: 4, abilities, level: 5 });
  const drift = pc({ dreamExhaustion: 5, abilities, level: 5 });

  // the SCORE survives — they have not become worse at dreaming
  assert.equal(R.abilityScore(drift, "dream"), 18);
  assert.equal(R.rawAbilityModifier(drift, "dream"), 4);
  // the MODIFIER is denied
  assert.equal(R.abilityModifier(clear, "dream"), 4);
  assert.equal(R.abilityModifier(drift, "dream"), 0);

  // and so everything priced off it drops by exactly that much (DE-06)
  assert.equal(R.ownDreamDC(clear) - R.ownDreamDC(drift), 4);
  assert.equal(R.cognitiveSavingThrowBonus(clear) - R.cognitiveSavingThrowBonus(drift), 4);
  // the Verum DC folds Dream in, so every Arcanum Veritas seal DC drops too. Juan confirmed this
  // inclusion on 2026-11-18 — it is the largest knock-on in the rework, so it is pinned here.
  assert.equal(R.verumDC(clear) - R.verumDC(drift), 4);
  // a CogST at Identity Drift is the highest ability alone
  assert.equal(R.cognitiveSavingThrowBonus(drift), 4);

  // ...and the things that must NOT move, because they read the SCORE and not the modifier
  assert.equal(R.cognitiveSenseUses(drift), 2, "Dream 18 still grants two uses");
  assert.equal(R.cognitiveSenseUses(clear), 2);
  // the seal ATTACK never included Dream — Proficiency plus the Verum Modifier, both untouched
  assert.equal(R.sealAttackBonus(drift), R.sealAttackBonus(clear));
});

test("The Hollowing: DC 22, every unconsciousness, three Fractures", () => {
  const abilities = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 20, dream: 18 };
  assert.equal(R.hollowingSave(pc({ dreamExhaustion: 5, abilities })), null, "level 6 only");

  // (g) d20 - 6 + highest ability vs DC 22 — the Dream modifier is gone, the -6 is not
  const h = R.hollowingSave(pc({ dreamExhaustion: 6, abilities }));
  assert.equal(h.dc, 22);
  assert.equal(h.parts.highestAbility, 5);
  assert.equal(h.parts.dreamModifier, 0);
  assert.equal(h.dreamModifierDenied, true);
  assert.equal(h.parts.dreamExhaustionPenalty, -6);
  assert.equal(h.bonus, -1, "+5 highest, no Dream modifier, -6 from Cognitive Collapse");
  assert.equal(h.fractures, 0);
  assert.equal(h.hollowed, false);

  // a failure is one Fracture, and the stages are named
  const one = R.hollowingSaveFailed(pc({ dreamExhaustion: 6, abilities, hollowingFractures: 0 }));
  assert.equal(one.hollowingFractures, 1);
  assert.equal(one.stage, "Hairline");
  assert.equal(one.hollowed, false);
  assert.equal(R.hollowingSaveFailed({ hollowingFractures: 1 }).stage, "Fractured");

  // (h) the third is Shattered and needs the DM
  const third = R.hollowingSaveFailed({ hollowingFractures: 2 });
  assert.equal(third.hollowingFractures, 3);
  assert.equal(third.stage, "Shattered");
  assert.equal(third.hollowed, true);
  assert.equal(third.dmResolutionRequired, true);
  // and it never runs past three
  assert.equal(R.hollowingSaveFailed({ hollowingFractures: 3 }).hollowingFractures, 3);
  // rest does nothing to them
  assert.equal(third.clearedByRest, false);

  // a character already Shattered reports it
  assert.equal(R.hollowingSave(pc({ dreamExhaustion: 6, abilities, hollowingFractures: 3 })).hollowed, true);
});

// ── Rests ───────────────────────────────────────────────────────────────
test("Safe Haven long rests clear Wounds only on the second consecutive one", () => {
  const first = pc({ wounds: 4, safeHavenRests: 0, hp: 10, maxHp: 50 });
  const p1 = R.restPreview(first, { kind: "long", safeHaven: true });
  assert.equal(p1.next.wounds, undefined);                      // not yet
  assert.equal(p1.next.safeHavenRests, 1);

  const second = pc({ wounds: 4, safeHavenRests: 1, hp: 10, maxHp: 50 });
  const p2 = R.restPreview(second, { kind: "long", safeHaven: true });
  assert.equal(p2.next.wounds, 0);
  assert.equal(p2.next.safeHavenRests, 2);

  // An ordinary long rest breaks the pair.
  assert.equal(R.restPreview(second, { kind: "long", safeHaven: false }).next.safeHavenRests, 0);

  // A long rest restores hit points to the modified maximum.
  assert.equal(R.restPreview(first, { kind: "long" }).next.hp, 50);
});

// ── The seven scores, skills and modifiers ──────────────────────────────
test("Dream is the seventh ability and starts at 10", () => {
  assert.equal(R.ABILITIES.length, 7);
  assert.equal(R.ABILITIES.at(-1), "dream");
  assert.equal(R.STANDARD_ABILITIES.length, 6);
  assert.equal(R.blankCharacter().abilities.dream, R.DREAM_START);
  assert.equal(R.DREAM_START, 10);

  // The table's current value is above the documented cap of 20 and must still read correctly.
  assert.equal(R.abilityMod(24), 7);
});

test("the four Dream skills and Harvesting's selectable ability", () => {
  assert.deepEqual(R.DREAM_SKILLS.sort(), ["alter", "fabricate", "incept", "reveal"]);

  // Harvesting is Wisdom OR Intelligence, chosen per check — and nothing else changes.
  const ch = pc({ level: 5, abilities: { wis: 10, int: 18 }, skills: { harvesting: 1 } });
  assert.equal(R.skillTotal(ch, "harvesting", "wis"), 3);       // +0 wis, +3 prof
  assert.equal(R.skillTotal(ch, "harvesting", "int"), 7);       // +4 int, +3 prof
  // An ineligible ability falls back to the first eligible one rather than silently using it.
  assert.equal(R.skillTotal(ch, "harvesting", "cha"), R.skillTotal(ch, "harvesting", "wis"));

  // A Dream skill rides the Dream score.
  const dreamer = pc({ level: 5, abilities: { dream: 24 }, skills: { incept: 1 } });
  assert.equal(R.skillTotal(dreamer, "incept"), 10);            // +7 dream, +3 prof
});

test("named modifiers add to totals without touching the base score", () => {
  const ch = pc({
    level: 5, ac: 16, speed: 30, maxHp: 80, hp: 80,
    abilities: { str: 14, dex: 12 },
    modifiers: [
      { id: "m1", target: "ac", amount: 2, reason: "Shield of Faith", rounds: 10 },
      { id: "m2", target: "ability:str", amount: 4, reason: "Enlarge", rounds: 3 },
      { id: "m3", target: "speed", amount: -10, reason: "Difficult going", rounds: null },
      { id: "m4", target: "ac", amount: 1, reason: "Ring", rounds: null },
      { id: "m5", target: "ac", amount: 5, reason: "Expired buff", active: false },
    ],
  });
  assert.equal(R.armorClass(ch), 19);                           // 16 + 2 + 1, the inactive one ignored
  assert.equal(R.abilityScore(ch, "str"), 18);                  // base 14 untouched underneath
  assert.equal(ch.abilities.str, 14);
  assert.equal(R.abilityModifier(ch, "str"), 4);
  assert.equal(R.speed(ch), 20);

  // Every total can show where it came from.
  const why = R.contributions(ch.modifiers, "ac");
  assert.equal(why.length, 2);
  assert.deepEqual(why.map(c => c.reason), ["Shield of Faith", "Ring"]);
});

test("a confirmed round expires timed modifiers in place and leaves permanent ones", () => {
  let state = {
    round: 1,
    modifiers: [
      { id: "a", target: "ac", amount: 2, reason: "Shield of Faith", rounds: 2 },
      { id: "b", target: "ac", amount: 1, reason: "Ring", rounds: null },
    ],
  };

  state = { ...state, ...R.advanceRound(state.modifiers, state.round) };
  assert.equal(state.round, 2);
  assert.equal(state.modifiers[0].rounds, 1);
  assert.equal(state.ended.length, 0);

  state = { ...state, ...R.advanceRound(state.modifiers, state.round) };
  assert.equal(state.round, 3);
  assert.equal(state.modifiers[0].active, false);               // inactive, not deleted
  assert.equal(state.modifiers[0].rounds, 0);
  assert.equal(state.modifiers[0].expiredRound, 3);
  assert.deepEqual(state.ended.map(m => m.reason), ["Shield of Faith"]);
  assert.equal(state.modifiers[1].rounds, null);                // the permanent one is untouched
  assert.equal(state.modifiers.length, 2);                      // history is kept
});

// ── Hit points ──────────────────────────────────────────────────────────
test("damage eats temporary HP first and flags Wound triggers without applying them", () => {
  const ch = pc({ hp: 40, maxHp: 40, tempHp: 5, wounds: 0, injuries: [] });

  const light = R.applyDamage(ch, 3);
  assert.equal(light.tempHp, 2);
  assert.equal(light.hp, 40);
  assert.deepEqual(light.woundTriggers, []);

  // 20 of a 40 maximum is half, so the half-max trigger is raised for adjudication.
  const heavy = R.applyDamage(ch, 25);
  assert.equal(heavy.tempHp, 0);
  assert.equal(heavy.hp, 20);
  assert.deepEqual(heavy.woundTriggers, ["halfMaxHp"]);
  assert.equal(heavy.concentrationDC, 12);                      // max(10, 12) + 0 + 0

  const out = R.applyDamage(ch, 100, { critical: true });
  assert.equal(out.hp, 0);
  assert.deepEqual(out.woundTriggers, ["halfMaxHp", "zeroHp", "critical"]);

  // Wounds are flagged, never auto-applied: the sheet asks the table.
  assert.equal(ch.wounds, 0);
});

test("healing is capped at the modified maximum and temporary HP does not stack", () => {
  const ch = pc({ hp: 10, maxHp: 40, tempHp: 6 });
  assert.equal(R.applyHealing(ch, 100).hp, 40);
  assert.equal(R.applyHealing(ch, 5).healed, 5);

  assert.deepEqual(R.applyTempHp(ch, 4), { tempHp: 6, replaced: false });   // the better one stands
  assert.deepEqual(R.applyTempHp(ch, 9), { tempHp: 9, replaced: true });

  // A maxHp modifier raises the ceiling healing may reach.
  const buffed = pc({ hp: 10, maxHp: 40, modifiers: [{ target: "maxHp", amount: 10, reason: "Aid" }] });
  assert.equal(R.maxHp(buffed), 50);
  assert.equal(R.applyHealing(buffed, 100).hp, 50);
});

test("regaining a hit point from zero clears the death saves, and only from zero", () => {
  const down = pc({ hp: 0, maxHp: 40, deathSaveSuccesses: 1, deathSaveFailures: 2 });

  assert.equal(R.applyHealing(down, 1).revived, true);
  assert.equal(R.applyHealing(down, 0).revived, false);          // nothing regained, nothing cleared
  assert.equal(R.applyHealing(pc({ hp: 8, maxHp: 40 }), 5).revived, false);

  // A hit die on a short rest is a way back up like any other.
  const withDice = pc({ hp: 0, maxHp: 40, hitDice: "3d8", abilities: { con: 10 } });
  assert.equal(R.spendHitDie(withDice, 8, 5).revived, true);

  // A long rest carries it in its own preview rather than doing it quietly.
  const rested = R.restPreview(down, { kind: "long" });
  assert.equal(rested.next.deathSaveSuccesses, 0);
  assert.equal(rested.next.deathSaveFailures, 0);
  assert.ok(rested.changes.some(c => c.label === "Death saves"));

  // Someone who went down with a clean slate gets no line about it.
  const clean = R.restPreview(pc({ hp: 0, maxHp: 40 }), { kind: "long" });
  assert.equal(clean.changes.some(c => c.label === "Death saves"), false);

  // And the predicate itself, which is what every path asks.
  assert.equal(R.clearsDeathSaves(0, 1), true);
  assert.equal(R.clearsDeathSaves(0, 0), false);
  assert.equal(R.clearsDeathSaves(3, 9), false);
});

// ── Arcanum Veritas and Cognition DCs ───────────────────────────────────
test("Verum DC folds Dream in on top of the highest ability modifier", () => {
  const ch = pc({ level: 5, abilities: { cha: 18, dream: 16 } });
  assert.equal(R.verumModifier(ch), 4);
  assert.equal(R.verumDC(ch), 8 + 3 + 4 + 3);                   // 18
  assert.equal(R.sealAttackBonus(ch), 7);
  assert.equal(R.sealUses(ch), 3);                              // seals per long rest = PB
  assert.equal(R.ownDreamDC(ch), 15 + 3 + 3);                   // 21

  // Dream is excluded from the Verum Modifier itself — it is added separately, never twice.
  const dreamOnly = pc({ level: 5, abilities: { dream: 24 } });
  assert.equal(R.verumModifier(dreamOnly), 0);
});

test("Cognitive Sense grants a second shared use at Dream 18", () => {
  assert.equal(R.cognitiveSenseUses(pc({ abilities: { dream: 17 } })), 1);
  assert.equal(R.cognitiveSenseUses(pc({ abilities: { dream: 18 } })), 2);
});

test("Cognition learn DCs are 5 x Tier, +5 for a half, +10 for full", () => {
  assert.equal(R.cognitionLearnDC("I", "quarter"), 5);
  assert.equal(R.cognitionLearnDC("I", "full"), 15);
  assert.equal(R.cognitionLearnDC("II", "half"), 15);
  assert.equal(R.cognitionLearnDC("III", "full"), 25);          // the Epiphany DC
  assert.equal(R.cognitionLearnDC("V", "full"), 35);

  assert.equal(R.cognitionNeedsEpiphany("II"), false);
  assert.equal(R.cognitionNeedsEpiphany("III"), true);

  // The roll is 1d20 + Dream modifier, which at the table's 24 is +7.
  assert.equal(R.cognitionUnderstandingBonus(pc({ abilities: { dream: 24 } })), 7);
});

test("a turn is one of each until something grants more", () => {
  const plain = pc({});
  assert.deepEqual(R.turnAllowance(plain), { action: 1, bonus: 1, reaction: 1 });

  // Haste grants an Action; a Grimm grants a second Reaction. Both stack onto the base.
  const hasted = pc({ grants: [
    { id: "g1", kind: "action", n: 1, rounds: 10, why: "Haste", active: true },
    { id: "g2", kind: "reaction", n: 1, rounds: null, why: "Vidarr", active: true },
  ] });
  assert.deepEqual(R.turnAllowance(hasted), { action: 2, bonus: 1, reaction: 2 });

  // An expired grant is kept as history, so it must not keep paying out.
  const spent = pc({ grants: [{ id: "g1", kind: "action", n: 2, rounds: 0, why: "Haste", active: false }] });
  assert.equal(R.turnAllowance(spent).action, 1);

  // A cost nobody has by default only appears once it is granted.
  assert.equal(R.turnAllowance(plain).quick, undefined);
  assert.equal(R.turnAllowance(pc({ grants: [{ kind: "quick", n: 1, active: true }] })).quick, 1);

  // A grant of an unknown kind is ignored rather than inventing a row.
  assert.deepEqual(R.turnAllowance(pc({ grants: [{ kind: "nonsense", n: 9, active: true }] })),
    { action: 1, bonus: 1, reaction: 1 });
});

test("the old boolean `used` still reads as one spent slot", () => {
  // Sheets saved before grants existed stored `used: { action: true }`.
  assert.equal(R.turnUsed({ used: { action: true } }, "action"), 1);
  assert.equal(R.turnUsed({ used: { action: 2 } }, "action"), 2);
  assert.equal(R.turnUsed({ used: {} }, "action"), 0);
  assert.equal(R.turnUsed({}, "action"), 0);
  assert.equal(R.turnUsed({ used: { action: -3 } }, "action"), 0);
  assert.equal(R.turnSpent({ used: { action: true, bonus: 1 } }), 2);
});

test("a timed grant expires in place on a confirmed round", () => {
  const grants = [
    { id: "g1", kind: "action", n: 1, rounds: 1, why: "Haste", active: true },
    { id: "g2", kind: "bonus", n: 1, rounds: null, why: "Cunning Action", active: true },
  ];
  const { list, ended } = R.tickTimed(grants, 4);
  assert.equal(ended.length, 1);
  assert.equal(ended[0].why, "Haste");
  assert.equal(list[0].active, false);           // kept, not deleted
  assert.equal(list[0].expiredRound, 5);
  assert.equal(list[1].active, true);            // permanent is untouched
  assert.deepEqual(R.turnAllowance({ grants: list }), { action: 1, bonus: 2, reaction: 1 });
});

test("the engine carries a rules version", () => {
  assert.equal(typeof R.RULES_VERSION, "string");
  assert.equal(R.blankCharacter().rulesVersion, R.RULES_VERSION);
});

// ── Class progression ───────────────────────────────────────────────────
// These run against the SRD the app actually ships, not a fixture written to match the code: if the
// compendium is rebuilt and a class's shape changes, these are what notice.

import { readFile } from "node:fs/promises";
import * as fc from "../js/fc5e.mjs";

const SRD = JSON.parse(await readFile(new URL("../data/srd-core.json", import.meta.url), "utf8"));
const DEFS = Object.fromEntries(SRD.classes.map(c => [c.name.toLowerCase(), c]));
const def = name => DEFS[name.toLowerCase()];

test("a feature name carries its group in a prefix", () => {
  assert.deepEqual(R.featureGroup("Fighting Style: Archery"), { group: "Fighting Style", label: "Archery" });
  assert.deepEqual(R.featureGroup("Second Wind"), { group: "", label: "Second Wind" });
  // One subclass under two headings is one subclass.
  assert.equal(R.subclassKey("Oath of Devotion Channel Divinity"), "Oath of Devotion");
  assert.equal(R.subclassKey("Life Domain"), "Life Domain");
});

test("subclasses are read out of the data, never hard-coded", () => {
  // Every archetype in the SRD, and the level it first speaks at. A menu is not one of them.
  assert.deepEqual(R.subclassOptions(def("Cleric")), [{ name: "Life Domain", level: 1 }]);
  assert.deepEqual(R.subclassOptions(def("Wizard")), [{ name: "School of Evocation", level: 2 }]);
  assert.deepEqual(R.subclassOptions(def("Fighter")), [{ name: "Champion", level: 3 }]);
  assert.ok(!R.subclassOptions(def("Fighter")).some(s => s.name === "Fighting Style"));
  assert.deepEqual(R.subclassOptions(def("Warlock")).map(s => s.name),
    ["The Archfey", "The Fiend", "The Great Old One"]);
});

test("choosing the subclass once brings its later features on its own", () => {
  const without = R.classProgress(def("Cleric"), 8);
  // Nothing of any domain's until one is chosen, and the choice is the pending one.
  assert.ok(!without.granted.some(f => f.name.startsWith("Life Domain")));
  assert.equal(without.choices.find(c => c.kind === "subclass")?.level, 1);

  const chosen = R.classProgress(def("Cleric"), 8, { subclass: "Life Domain" });
  const names = chosen.granted.map(f => f.name);
  assert.ok(names.includes("Life Domain: Disciple of Life"));       // level 1, the level it was picked
  assert.ok(names.includes("Life Domain Channel Divinity: Preserve Life")); // level 2, unasked
  assert.ok(names.includes("Life Domain: Blessed Healer"));          // level 6, unasked
  assert.ok(names.includes("Life Domain: Divine Strike"));           // level 8, unasked
  // Level 17's is still out of reach at 8, and the subclass question is settled.
  assert.ok(!names.includes("Life Domain: Supreme Healing"));
  assert.ok(!chosen.choices.some(c => c.kind === "subclass"));
});

test("a menu is a pending choice until it is picked, and then it is a feature", () => {
  const open = R.classProgress(def("Fighter"), 1);
  const style = open.choices.find(c => c.group === "Fighting Style");
  assert.equal(style.pick, 1);
  assert.equal(style.done, false);
  assert.equal(style.options.length, 6);
  assert.ok(!open.granted.some(f => f.name.startsWith("Fighting Style:")));

  const picked = R.classProgress(def("Fighter"), 1, { picks: { "1:Fighting Style": ["Fighting Style: Defense"] } });
  assert.ok(picked.granted.some(f => f.name === "Fighting Style: Defense"));
  assert.equal(picked.choices.find(c => c.group === "Fighting Style").done, true);
  // One style, not six: the five not chosen are simply absent.
  assert.equal(picked.granted.filter(f => f.name.startsWith("Fighting Style:")).length, 1);

  // A pick that is no longer on offer is ignored rather than granted — a changed import must not
  // leave a feature behind that its class no longer has.
  const stale = R.classProgress(def("Fighter"), 1, { picks: { "1:Fighting Style": ["Fighting Style: Nonsense"] } });
  assert.ok(!stale.granted.some(f => f.name.startsWith("Fighting Style:")));
});

// ── The three shapes a "Prefix: Name" feature can be ────────────────────
// Built by hand rather than from a book, because the books that show these are not the SRD and
// cannot be committed here. Each one is the shape a real class file uses, reduced to the bone.
const madeUpClass = levels => ({ name: "Testclass", hd: 8, levels });

test("a category announces the archetypes instead of being one, and names the question", () => {
  // How every non-SRD book writes it: the class announces each archetype, and the archetype then
  // speaks for itself at later levels.
  const def = madeUpClass({
    3: { features: [
      { name: "Martial Archetype: Champion", text: "You are a Champion.", optional: true },
      { name: "Martial Archetype: Samurai", text: "You are a Samurai.", optional: true },
      { name: "Champion: Improved Critical", text: "Crit on 19.", optional: true },
      { name: "Samurai: Fighting Spirit", text: "Advantage once.", optional: true },
    ] },
    7: { features: [{ name: "Champion: Remarkable Athlete", text: "Half proficiency.", optional: true }] },
    10: { features: [{ name: "Samurai: Tireless Spirit", text: "Regain on initiative.", optional: true }] },
  });
  const shape = R.classGroups(def);

  // "Martial Archetype" is the question, not an answer to it.
  assert.deepEqual(shape.archetypes.map(a => a.name), ["Champion", "Samurai"]);
  assert.equal(shape.label, "Martial Archetype");
  assert.equal(shape.kinds.get("Martial Archetype"), "category");
  assert.equal(shape.kinds.get("Champion"), "archetype");

  // The announcement is matched on its LABEL and the archetype's own features on their PREFIX, so a
  // Champion gets both of theirs and none of the Samurai's.
  const champ = R.classProgress(def, 7, { subclass: "Champion" });
  const names = champ.granted.map(f => f.name);
  assert.deepEqual(names, ["Martial Archetype: Champion", "Champion: Improved Critical", "Champion: Remarkable Athlete"]);
  assert.ok(!names.some(n => n.includes("Samurai")));

  // And the choice carries the class's own word for itself.
  const open = R.classProgress(def, 3).choices.find(c => c.kind === "subclass");
  assert.equal(open.label, "Martial Archetype");
  assert.deepEqual(open.options.map(o => o.name), ["Champion", "Samurai"]);
});

test("the archetype is asked for when the class announces it, not when the earliest one speaks", () => {
  // A campaign archetype that grants something at level 1 must not drag the question down to level 1
  // for everyone. The Wizard's own Arcane Tradition is announced at 2; the vault's School of Blade
  // Dancing starts dancing at 1, and reading the minimum asked every Wizard to choose a tradition
  // before the class offers one.
  const def = madeUpClass({
    1: { features: [{ name: "Blade Dancing: First Dance", text: "You begin dancing.", optional: true }] },
    2: { features: [
      { name: "Arcane Tradition: Blade Dancing", text: "Choose this school.", optional: true },
      { name: "Arcane Tradition: Evocation", text: "Choose this school.", optional: true },
      { name: "Evocation: Sculpt Spells", text: "Shape the blast.", optional: true },
    ] },
    6: { features: [{ name: "Blade Dancing: Second Dance", text: "You dance better.", optional: true }] },
  });
  const shape = R.classGroups(def);
  assert.equal(shape.askedAt, 2, "the announcement is the authority");
  assert.equal(shape.label, "Arcane Tradition");

  // Nothing is asked at 1, and the question appears at 2.
  assert.ok(!R.classProgress(def, 1).choices.some(c => c.kind === "subclass"));
  assert.equal(R.classProgress(def, 2).choices.find(c => c.kind === "subclass")?.level, 2);

  // Having chosen at 2, the level-1 feature is still granted — it was always theirs to have.
  const danced = R.classProgress(def, 2, { subclass: "Blade Dancing" }).granted.map(f => f.name);
  assert.ok(danced.includes("Blade Dancing: First Dance"));
  assert.ok(danced.includes("Arcane Tradition: Blade Dancing"));
  assert.ok(!danced.some(n => n.startsWith("Evocation:")));

  // A class that never announces still falls back to the earliest archetype level.
  const quiet = R.classGroups(madeUpClass({
    3: { features: [{ name: "Thief: Fast Hands", text: "Quick fingers.", optional: true }] },
    9: { features: [{ name: "Thief: Supreme Sneak", text: "Quieter still.", optional: true }] },
  }));
  assert.equal(quiet.askedAt, 3);
  assert.equal(quiet.label, "Subclass");
});

test("a group spent at one level is a menu; one that speaks again is an archetype", () => {
  // Pact Boon offers its three pacts at level 3 and is never heard from again. Nothing else in the
  // data separates it from an archetype — both are a prefix over a list of alternatives.
  const def = madeUpClass({
    3: { features: [
      { name: "Pact Boon: Pact of the Blade", text: "A weapon.", optional: true },
      { name: "Pact Boon: Pact of the Tome", text: "A book.", optional: true },
      { name: "The Fiend: Dark One's Blessing", text: "Temp HP.", optional: true },
    ] },
    6: { features: [{ name: "The Fiend: Dark One's Own Luck", text: "Add d10.", optional: true }] },
  });
  const shape = R.classGroups(def);
  assert.equal(shape.kinds.get("Pact Boon"), "menu");
  assert.equal(shape.kinds.get("The Fiend"), "archetype");
  assert.deepEqual(shape.archetypes.map(a => a.name), ["The Fiend"]);

  // So the pact is a choice to resolve, and picking one grants exactly that one.
  const open = R.classProgress(def, 3, { subclass: "The Fiend" });
  const pact = open.choices.find(c => c.group === "Pact Boon");
  assert.equal(pact.options.length, 2);
  assert.equal(pact.pick, null);
  const picked = R.classProgress(def, 3, { subclass: "The Fiend",
    picks: { "3:Pact Boon": ["Pact Boon: Pact of the Blade"] } });
  assert.ok(picked.granted.some(f => f.name === "Pact Boon: Pact of the Blade"));
  assert.ok(!picked.granted.some(f => f.name === "Pact Boon: Pact of the Tome"));
});

test("merging the same class from several books makes one class", () => {
  // The shape every supplement uses: the base book carries the whole class, and the supplement
  // carries only the name and the archetypes it adds. Posted unmerged, the second would be a second
  // Fighter with no hit die — and the catalogue keeps whichever it read last.
  const base = { name: "Fighter", hd: 10, proficiency: "Strength Saving Throws, Athletics",
    numSkills: 2, levels: {
      1: { features: [{ name: "Second Wind", text: "Regain hp." }], slots: [0, 0] },
      3: { features: [{ name: "Champion: Improved Critical", text: "19-20.", optional: true }] },
      4: { scoreImprovement: true },
    } };
  const supplement = { name: "Fighter", levels: {
    3: { features: [{ name: "Samurai: Fighting Spirit", text: "Advantage.", optional: true }] },
    7: { features: [{ name: "Samurai: Elegant Courtier", text: "Wisdom saves.", optional: true }] },
  } };

  const one = fc.mergeClassDefs(base, supplement);
  assert.equal(one.hd, 10, "the scalars come from the book that states them");
  assert.equal(one.numSkills, 2);
  assert.deepEqual(Object.keys(one.levels).map(Number).sort((a, b) => a - b), [1, 3, 4, 7]);
  assert.deepEqual(one.levels[3].features.map(f => f.name),
    ["Champion: Improved Critical", "Samurai: Fighting Spirit"], "a shared level concatenates");
  assert.equal(one.levels[4].scoreImprovement, true);
  assert.deepEqual(one.levels[1].slots, [0, 0], "the base class owns its own progression");

  // Both archetypes are now on offer from the one class.
  assert.deepEqual(R.subclassOptions(one).map(s => s.name), ["Champion", "Samurai"]);

  // Merging the same file twice must not double anything — re-importing a corrected book is normal.
  const twice = fc.mergeClassDefs(one, supplement);
  assert.deepEqual(twice.levels[3].features.map(f => f.name),
    ["Champion: Improved Critical", "Samurai: Fighting Spirit"]);
  assert.equal(fc.mergeClassDefs(null, supplement), supplement);
  assert.equal(fc.mergeClassDefs(base, null), base);
});

test("a campaign archetype can replace a published one of the same name", () => {
  // The vault's own School of Necromancy is not the Player's Handbook's, and it reuses four of its
  // five feature names. Merged without saying so, a Necromancer gets both readings of Grim Harvest.
  const book = { name: "Wizard", hd: 6, levels: {
    2: { features: [
      { name: "Arcane Tradition", text: "Choose a tradition." },
      { name: "School of Necromancy: Grim Harvest", text: "The published one.", optional: true },
      { name: "School of Evocation: Sculpt Spells", text: "Untouched.", optional: true },
    ] },
    6: { features: [{ name: "School of Necromancy: Undead Thralls", text: "The published one.", optional: true }] },
  } };
  const vault = { name: "Wizard", levels: {
    2: { features: [{ name: "School of Necromancy: Grim Harvest", text: "The Ephemer one.", optional: true }] },
    6: { features: [{ name: "School of Necromancy: Undead Thralls", text: "The Ephemer one.", optional: true }] },
  } };

  const merged = fc.mergeClassDefs(book, vault, { replaceGroups: ["School of Necromancy"] });
  const necro = R.classProgress(merged, 6, { subclass: "School of Necromancy" }).granted
    .filter(f => f.name.startsWith("School of Necromancy:"));
  assert.equal(necro.length, 2, "five features, not ten of two different minds");
  assert.ok(necro.every(f => f.text === "The Ephemer one."));

  // Only the named group goes. Another archetype on the same class is untouched, and so is the
  // class's own announcement of the choice.
  const evoker = R.classProgress(merged, 2, { subclass: "School of Evocation" }).granted;
  assert.ok(evoker.some(f => f.name === "School of Evocation: Sculpt Spells"));
  assert.ok(evoker.some(f => f.name === "Arcane Tradition"));
  // Both archetypes are still on offer; replacing is not removing.
  assert.deepEqual(R.subclassOptions(merged).map(s => s.name),
    ["School of Evocation", "School of Necromancy"]);

  // And this is why the flag has to exist. Without it the merge de-duplicates by name and the FIRST
  // definition wins, so the published text stays and the campaign's is dropped on the floor — the
  // count looks right, the rules are wrong, and nothing anywhere says so.
  const naive = fc.mergeClassDefs(book, vault);
  const quiet = R.classProgress(naive, 6, { subclass: "School of Necromancy" }).granted
    .filter(f => f.name.startsWith("School of Necromancy:"));
  assert.equal(quiet.length, 2);
  assert.ok(quiet.every(f => f.text === "The published one."), "the campaign's version is lost silently");
});

test("a bare-named menu takes its name from the feature that announces it", () => {
  const w = R.classProgress(def("Warlock"), 2);
  const inv = w.choices.find(c => c.label === "Eldritch Invocations");
  assert.ok(inv, "the invocation menu is labelled by its own announcement");
  assert.ok(inv.options.length > 20);
  assert.equal(inv.pick, null);                   // the class table says how many; the player counts
});

test("a class resource is a feature with uses, sized by the level reached", () => {
  const monk2 = R.classProgress(def("Monk"), 2).resources.find(r => r.name === "Ki Points");
  const monk9 = R.classProgress(def("Monk"), 9).resources.find(r => r.name === "Ki Points");
  assert.equal(monk2.uses, 2);
  assert.equal(monk9.uses, 9);                    // the latest row at or below the level wins
  assert.equal(monk9.reset, "s");
  assert.equal(monk9.id, "res:Monk:Ki Points");
});

test("spell slots are exact for one caster and reported for two", () => {
  const one = R.featurePlan([{ name: "Wizard", level: 5 }], DEFS);
  assert.deepEqual(one.slots.slice(0, 4), [4, 3, 2, 0]);
  assert.equal(one.cantripsKnown, 4);
  assert.deepEqual(one.multiclassCasters, []);

  const two = R.featurePlan([{ name: "Wizard", level: 5 }, { name: "Cleric", level: 3 }], DEFS);
  assert.equal(two.slots, null);                  // the 2014 multiclass table is not guessed at
  assert.deepEqual(two.multiclassCasters, ["Wizard", "Cleric"]);
});

test("a class the catalogue has never heard of costs nothing", () => {
  const plan = R.featurePlan([{ name: "Oneiromancer", level: 7 }], DEFS);
  assert.deepEqual(plan.unknown, ["Oneiromancer"]);
  assert.deepEqual(plan.granted, []);
  assert.equal(plan.totalLevel, 7);
});

test("hit dice are one pool per die size", () => {
  assert.equal(R.hitDicePool([{ name: "Wizard", level: 11 }], DEFS), "11d6");
  assert.equal(R.hitDicePool([{ name: "Fighter", level: 2 }, { name: "Rogue", level: 9 }], DEFS), "2d10 + 9d8");
  assert.equal(R.hitDicePool([{ name: "Nothing", level: 3 }], DEFS), "");
});

test("reconciling keeps what the player owns and drops what the character lost", () => {
  const granted = R.featurePlan([{ name: "Monk", level: 3, subclass: "Way of the Open Hand" }], DEFS).granted;
  const existing = [
    { id: "x1", name: "A promise to Milo", source: "" },                 // typed by hand
    { id: "res:Monk:Ki Points", name: "Ki Points", uses: 2, used: 2 },   // derived, two spent
    { id: "cls:Monk:3:Way of the Shadow: Shadow Arts", name: "Shadow Arts", source: "class" },
  ];
  const { features, added, removed } = R.reconcileFeatures(existing, granted);

  assert.ok(features.some(f => f.id === "x1"), "a hand-written feature is never touched");
  const ki = features.find(f => f.id === "res:Monk:Ki Points");
  assert.equal(ki.uses, 3);          // the pool size comes from the data, which has moved on
  assert.equal(ki.used, 2);          // what the player spent is theirs and survives
  assert.ok(!features.some(f => f.name === "Shadow Arts"), "an archetype the character does not have goes");
  assert.equal(removed.length, 1);
  assert.ok(added.some(f => f.name === "Way of the Open Hand: Open Hand Technique"));

  // Spent uses can never exceed a pool that shrank — a rolled-back level must not leave 9 of 2.
  const shrunk = R.reconcileFeatures([{ id: "res:Monk:Ki Points", uses: 9, used: 9 }],
    R.featurePlan([{ name: "Monk", level: 2 }], DEFS).granted);
  assert.equal(shrunk.features.find(f => f.id === "res:Monk:Ki Points").used, 2);
});

test("the level-up plan says what the level will bring before anything is written", () => {
  const ch = { ...R.blankCharacter(), level: 3,
    classes: [{ name: "Fighter", level: 3, subclass: "Champion", picks: { "1:Fighting Style": ["Fighting Style: Defense"] } }],
    features: [] };
  const p = R.levelUpPlan(ch, DEFS);

  assert.equal(p.from, 3);
  assert.equal(p.to, 4);
  assert.equal(p.className, "Fighter");        // one class takes it without being asked
  assert.equal(p.needsClass, false);
  assert.equal(p.asi, true);                   // Fighter 4 is an ability score improvement
  assert.deepEqual(p.proficiency, { from: 2, to: 2 });
  assert.deepEqual(p.allocations, { honor: 1, morality: 1, levels: 1 });
  assert.equal(p.hitDice, "4d10");
  assert.equal(p.assigned, 4);
  // The subclass and the style already chosen are not asked about again.
  assert.ok(!p.choices.some(c => c.kind === "subclass"));
  assert.ok(!p.choices.some(c => c.group === "Fighting Style"));

  // Level 5 is not an ASI, and it is where the proficiency bonus moves.
  const at4 = { ...ch, level: 4, classes: [{ ...ch.classes[0], level: 4 }] };
  const q = R.levelUpPlan(at4, DEFS);
  assert.equal(q.asi, false);
  assert.deepEqual(q.proficiency, { from: 2, to: 3 });
  assert.ok(q.newFeatures.some(f => f.name === "Extra Attack"));
});

test("a level that starts a second class is a new class at level 1", () => {
  const ch = { ...R.blankCharacter(), level: 5, classes: [{ name: "Rogue", level: 5 }], features: [] };
  const p = R.levelUpPlan(ch, DEFS, { className: "Wizard" });
  assert.equal(p.newClass, true);
  assert.deepEqual(p.classes, [{ name: "Rogue", level: 5 }, { name: "Wizard", level: 1 }]);
  assert.equal(p.assigned, 6);
  assert.equal(p.hitDice, "5d8 + 1d6");
  assert.ok(p.newFeatures.some(f => f.name === "Arcane Recovery"));

  // With two classes and no class named, the plan refuses to choose for the player.
  const two = { ...ch, classes: p.classes };
  assert.equal(R.levelUpPlan(two, DEFS).needsClass, true);
});

test("a rest brings back only the resources whose rule is written down", () => {
  const ch = { ...R.blankCharacter(), level: 5, hp: 10, maxHp: 40, features: [
    { id: "res:Monk:Ki Points", name: "Ki Points", uses: 5, used: 5, reset: "s" },
    { id: "res:Fighter:Indomitable", name: "Indomitable", uses: 1, used: 1, reset: "l" },
    { id: "x1", name: "A favour owed", uses: 1, used: 1 },
  ] };
  const short = R.restPreview(ch, { kind: "short" });
  assert.equal(short.next.features.find(f => f.id === "res:Monk:Ki Points").used, 0);
  assert.equal(short.next.features.find(f => f.id === "res:Fighter:Indomitable").used, 1);
  assert.equal(short.next.features.find(f => f.id === "x1").used, 1, "a rule nobody wrote is not invented");

  const long = R.restPreview(ch, { kind: "long" });
  assert.equal(long.next.features.find(f => f.id === "res:Fighter:Indomitable").used, 0);
  assert.equal(long.next.hp, 40);
});

// ── Cognitions ──────────────────────────────────────────────────────────
// The learn DCs had been in this engine since the first pass with nothing in front of them. The
// sheet prints the whole table because the Tier of a Cognition the player has NOT been granted is
// deliberately withheld by the server — so the row they need is the one they read off.

test("the learn DC ladder is 5 x Tier, +5 for a half, +10 for full", () => {
  assert.equal(R.cognitionLearnDC("I", "quarter"), 5);
  assert.equal(R.cognitionLearnDC("I", "full"), 15);
  assert.equal(R.cognitionLearnDC("II", "half"), 15);
  assert.equal(R.cognitionLearnDC(3, "full"), 25);
  assert.equal(R.cognitionLearnDC("V", "quarter"), 25);
  assert.equal(R.cognitionLearnDC("nonsense", "full"), null);
  assert.equal(R.cognitionLearnDC("I", "nonsense"), null);

  const ladder = R.cognitionLadder();
  assert.deepEqual(ladder.map(t => t.tier), ["I", "II", "III", "IV", "V"]);
  assert.deepEqual(ladder[0].steps.map(s => s.dc), [5, 10, 10, 15]);
  assert.deepEqual(ladder[4].steps.map(s => s.dc), [25, 30, 30, 35]);
  // Tier III and above cannot be finished by rolling at all — the last step is the DM's to declare.
  assert.deepEqual(ladder.map(t => t.needsEpiphany), [false, false, true, true, true]);

  // The roll itself is Dream alone: proficiency does not enter into understanding one.
  const ch = { ...R.blankCharacter(), level: 11,
    abilities: { ...R.blankCharacter().abilities, dream: 18 }, skills: { incept: 2 } };
  assert.equal(R.cognitionUnderstandingBonus(ch), 4);

  // And the four marks say the same thing here as they do in the builder's own tracker.
  assert.equal(R.COGNITION_DEPTH_NOTE.length, 5);
  assert.match(R.COGNITION_DEPTH_NOTE[4], /Full/);
});

// ── Items ───────────────────────────────────────────────────────────────
// CS-051 asks that equipping an item apply its effect, and CS-052 and CS-065 for charges with a
// recharge trigger. The point of the design is that an item contributes ordinary modifiers, so none
// of the totals below needed new arithmetic to notice it.

const worn = (slot, item) => ({ ...R.blankCharacter(), ac: 10, speed: 30,
  equipment: { [slot]: { name: "x", ...item } } });

test("an equipped item's effects reach every total, and a carried one's do not", () => {
  const ring = { name: "Ring of Protection", magical: true, requiresAttunement: true, attuned: true,
    effects: [{ target: "ac", amount: 1 }, { target: "save:dex", amount: 1 }] };

  const on = worn("ring1", ring);
  assert.equal(R.armorClass(on), 11);
  assert.equal(R.saveTotal(on, "dex"), 1);
  assert.equal(R.itemEffects(on).length, 2);
  assert.equal(R.itemEffects(on)[0].reason, "Ring of Protection");
  assert.ok(R.isItemModifier(R.itemEffects(on)[0]));

  // Not attuned: it needs it, so it does nothing.
  const loose = worn("ring1", { ...ring, attuned: false });
  assert.equal(R.armorClass(loose), 10);
  assert.equal(R.itemIsActive(loose, loose.equipment.ring1, "slot:ring1"), false);

  // In the pack rather than on the hand: carrying a ring has never done anything.
  const packed = { ...R.blankCharacter(), ac: 10, carried: [ring] };
  assert.equal(R.armorClass(packed), 10);
  assert.equal(R.itemEffects(packed).length, 0);

  // A Dreamlike item is inactive while awake and in force in Insomnia, without the attunement
  // breaking either way (DM-14, RES-09).
  // Written with the retired boolean on purpose, because that is the shape eight live sheets are
  // in: it still means Dreamlike, and still behaves exactly as it did.
  const dreamy = worn("neck", { name: "Dreamt Pendant", insomniaOnly: true,
    effects: [{ target: "ability:dream", amount: 2 }] });
  assert.equal(R.abilityScore(dreamy, "dream"), R.DREAM_START);
  assert.equal(R.abilityScore({ ...dreamy, inInsomnia: true }, "dream"), R.DREAM_START + 2);

  // And it stacks with a hand-written modifier rather than replacing it — one list, one path.
  const blessed = { ...on, modifiers: [{ id: "m1", target: "ac", amount: 2, reason: "Shield of Faith", active: true }] };
  assert.equal(R.armorClass(blessed), 13);
  assert.deepEqual(R.contributions(R.activeModifiers(blessed), "ac").map(c => c.reason),
    ["Shield of Faith", "Ring of Protection"]);
});

test("a contribution says whether it lasts, and where it came from", () => {
  const ch = { ...R.blankCharacter(), ac: 10,
    equipment: { shoulders: { name: "Cloak of Protection", effects: [{ target: "ac", amount: 1 }] } },
    modifiers: [
      { id: "m1", target: "ac", amount: 2, reason: "Shield of Faith", rounds: 10, active: true },
      { id: "m2", target: "ac", amount: 1, reason: "A ruling of the DM's", rounds: null, active: true },
      { id: "m3", target: "ac", amount: 9, reason: "expired", rounds: 0, active: false },
    ] };

  const on = R.contributions(R.activeModifiers(ch), "ac");
  assert.deepEqual(on.map(c => [c.reason, c.permanent, c.source]), [
    ["Shield of Faith", false, ""],
    ["A ruling of the DM's", true, ""],
    ["Cloak of Protection", true, "item"],
  ]);
  assert.equal(R.armorClass(ch), 14, "an inactive one contributes nothing");

  // Which is the whole split the sheet draws: the round tracker holds what runs out, and everything
  // else is simply true of the character.
  assert.equal(on.filter(c => !c.permanent).length, 1);
  assert.equal(on.filter(c => c.permanent).length, 2);
  assert.equal(on.filter(c => c.source === "item").length, 1);
});

test("an item's effects reach the derived numbers that are not plain addition", () => {
  // Strength through an item moves carrying capacity, because capacity reads the score.
  const belt = worn("waist", { name: "Belt of Hill Giant Strength", requiresAttunement: true,
    attuned: true, effects: [{ target: "ability:str", amount: 11 }] });
  assert.equal(R.abilityScore(belt, "str"), 21);
  assert.equal(R.carryingCapacity(belt).capacity, 315);

  // And a save-DC item moves the Verum DC and a class DC alike.
  const rod = worn("mainHand", { name: "Rod of the Pact Keeper",
    effects: [{ target: "saveDc", amount: 1 }] });
  assert.equal(R.verumDC(rod), R.verumDC({ ...rod, equipment: {} }) + 1);
  assert.equal(R.spellSaveDC(rod, "cha"), R.spellSaveDC({ ...rod, equipment: {} }, "cha") + 1);
});

test("charges are spent, and come back on the trigger the item carries", () => {
  const wand = { name: "Wand of Magic Missiles",
    charges: { max: 7, used: 7, recharge: "dawn", regain: "1d6+1" } };
  const staff = { name: "Staff of Healing", charges: { max: 10, used: 4, recharge: "long", regain: "all" } };
  const pearl = { name: "Pearl of Power", charges: { max: 1, used: 1, recharge: "manual", regain: "all" } };

  const c = R.itemCharges(staff);
  assert.deepEqual([c.max, c.used, c.left, c.recharge, c.regain], [10, 4, 6, "long", "all"]);
  assert.equal(R.itemCharges({ name: "Rope" }), null, "no charges is not zero charges");

  assert.equal(R.spendCharges(staff, 1).used, 5);
  assert.equal(R.spendCharges(wand, 1), null, "nothing left to spend");
  assert.equal(R.restoreCharges(staff, 2).used, 2);
  assert.equal(R.restoreCharges(staff).used, 0, "no number means all of them");

  const ch = { ...R.blankCharacter(), hp: 9, maxHp: 9,
    equipment: { mainHand: wand }, carried: [staff, pearl] };

  // A short rest fires neither of these; a long rest fires the staff but not the wand.
  assert.deepEqual(R.rechargePlan(ch, { kind: "short" }), []);
  assert.deepEqual(R.rechargePlan(ch, { kind: "long" }).map(p => p.name), ["Staff of Healing"]);
  // Only once the rest is said to have carried through dawn does the wand come back.
  assert.deepEqual(R.rechargePlan(ch, { kind: "long", dawn: true }).map(p => p.name),
    ["Wand of Magic Missiles", "Staff of Healing"]);
  // The Pearl recharges on nothing — it waits to be told, and no rest ever claims it.
  assert.ok(!R.rechargePlan(ch, { kind: "long", dawn: true, dusk: true })
    .some(p => p.name === "Pearl of Power"));

  // A long rest resolves the "all" one itself and REPORTS the dice one rather than guessing it.
  const long = R.restPreview(ch, { kind: "long", dawn: true });
  assert.equal(R.itemCharges(long.next.carried[0]).used, 0, "the staff is full again");
  assert.equal(R.itemCharges(long.next.equipment.mainHand).used, 7, "the wand waits for its roll");
  assert.deepEqual(long.roll.map(r => [r.name, r.regain]), [["Wand of Magic Missiles", "1d6+1"]]);
  assert.ok(long.changes.some(c2 => /item charges/i.test(c2.label)));

  // Which the caller then applies with whatever it rolled.
  const after = R.applyRecharge(ch, [{ where: "slot:mainHand", by: 4 }]);
  assert.equal(R.itemCharges(after.equipment.mainHand).left, 4);
  assert.equal(R.itemCharges(after.carried[0]).used, 4, "nothing else moved");

  // Nothing spent, nothing said.
  const full = { ...ch, equipment: {}, carried: [{ ...staff, charges: { ...staff.charges, used: 0 } }] };
  assert.ok(!R.restPreview(full, { kind: "long", dawn: true }).changes
    .some(c2 => /item charges/i.test(c2.label)));
});

test("coin, weight and the optional encumbrance bands", () => {
  const coins = { pp: 2, gp: 30, ep: 0, sp: 40, cp: 50 };
  assert.equal(R.coinTotalGp(coins), 54.5);       // 20 + 30 + 4 + 0.5
  assert.equal(R.coinCount(coins), 122);
  assert.equal(R.coinWeight(coins), 2.44);

  const ch = { ...R.blankCharacter(), abilities: { ...R.blankCharacter().abilities, str: 10 },
    coins, equipment: { chest: { name: "Plate", weight: 65 } },
    carried: [{ name: "Rations", qty: 5, weight: 2 }, { name: "Letter", qty: 1 }] };

  assert.equal(R.itemWeightTotal({ weight: 2, qty: 5 }), 10);
  assert.deepEqual(R.carriedWeight(ch), { items: 75, coins: 2.44, total: 77.44 });
  assert.deepEqual(R.carryingCapacity(ch), { capacity: 150, encumbered: 50, heavilyEncumbered: 100 });
  assert.equal(R.encumbrance(ch).band, "light");
  assert.equal(R.encumbrance({ ...ch, carried: [], equipment: {}, coins: {} }).band, "none");
  // The plate alone is already past Strength 10's threshold, which is the point of the variant.
  assert.equal(R.encumbrance({ ...ch, carried: [] }).band, "light");
  assert.equal(R.encumbrance({ ...ch, equipment: { chest: { name: "Anvil", weight: 300 } } }).band, "over");

  // Capacity follows the score, items included — the belt test above is the other half of this.
  const strong = { ...ch, abilities: { ...ch.abilities, str: 20 } };
  assert.equal(R.carryingCapacity(strong).capacity, 300);
  assert.equal(R.encumbrance(strong).band, "none");
});

test("one item in one place: every address resolves to the same record", () => {
  const ch = { ...R.blankCharacter(),
    equipment: { mainHand: { name: "Dagger" }, head: { name: "" } },
    carried: [{ name: "Rope" }, { name: "" }, { name: "Torch" }] };

  assert.deepEqual(R.allItems(ch).map(r => [r.where, r.item.name]),
    [["slot:mainHand", "Dagger"], ["pack:0", "Rope"], ["pack:2", "Torch"]]);
  assert.equal(R.findItem(ch, "slot:mainHand").item.name, "Dagger");
  assert.equal(R.findItem(ch, "pack:2").item.name, "Torch");
  assert.equal(R.findItem(ch, "pack:1"), null, "an unnamed row is not an item");
  assert.equal(R.findItem(ch, "slot:feet"), null);
});

// ── Hit dice ────────────────────────────────────────────────────────────
// CS-031 asks for expenditure with the Constitution bonus applied. The pool was derived and shown
// and there was no way to spend one: a short rest said "choose how many below" and there was
// nothing below.

test("the pool is read back out of the string the sheet shows", () => {
  assert.deepEqual(R.parseHitDice("2d10 + 9d8"), [{ die: 10, n: 2 }, { die: 8, n: 9 }]);
  assert.deepEqual(R.parseHitDice("11d6"), [{ die: 6, n: 11 }]);
  // Biggest die first however it was typed, and two entries of a size are one pool.
  assert.deepEqual(R.parseHitDice("3d6 + 2d12 + 1d6"), [{ die: 12, n: 2 }, { die: 6, n: 4 }]);
  assert.deepEqual(R.parseHitDice("5 D 8"), [{ die: 8, n: 5 }]);
  assert.deepEqual(R.parseHitDice("nonsense"), []);
  assert.deepEqual(R.parseHitDice(""), []);
  assert.equal(R.formatHitDice([{ die: 10, n: 2 }, { die: 8, n: 0 }]), "2d10");

  // Which means a derived pool and a hand-typed one are the same thing to everything downstream.
  assert.equal(R.hitDicePool([{ name: "Fighter", level: 2 }, { name: "Rogue", level: 9 }], DEFS),
    "2d10 + 9d8");
});

test("spending a hit die rolls it and adds Constitution", () => {
  // Constitution 16 (+3), 20 of 44 hit points, a 2/9 split pool with one d8 already gone.
  const ch = { ...R.blankCharacter(), level: 11, hp: 20, maxHp: 44,
    abilities: { ...R.blankCharacter().abilities, con: 16 },
    hitDice: "2d10 + 9d8", hitDiceUsed: { 8: 1 } };

  const st = R.hitDiceState(ch);
  assert.deepEqual(st.rows, [{ die: 10, n: 2, used: 0, left: 2 }, { die: 8, n: 9, used: 1, left: 8 }]);
  assert.deepEqual([st.total, st.used, st.left], [11, 1, 10]);

  const out = R.spendHitDie(ch, 10, 6);
  assert.equal(out.con, 3);
  assert.equal(out.regained, 9);                 // 6 + 3
  assert.equal(out.healed, 9);
  assert.equal(out.hp, 29);
  assert.deepEqual(out.hitDiceUsed, { 8: 1, 10: 1 });

  // Healing never exceeds the maximum, and the two numbers are reported apart so the dialog can
  // say "9 rolled, and you were near your maximum".
  const nearly = R.spendHitDie({ ...ch, hp: 42 }, 10, 6);
  assert.equal(nearly.regained, 9);
  assert.equal(nearly.healed, 2);
  assert.equal(nearly.hp, 44);

  // A Constitution penalty cannot make a hit die cost you hit points.
  const frail = { ...ch, abilities: { ...ch.abilities, con: 4 } };          // -3
  assert.equal(R.spendHitDie(frail, 8, 1).regained, 0);
  assert.equal(R.spendHitDie(frail, 8, 1).healed, 0);

  // A size that is spent out, and a size the character does not have.
  assert.equal(R.spendHitDie({ ...ch, hitDiceUsed: { 10: 2, 8: 9 } }, 10, 5), null);
  assert.equal(R.spendHitDie(ch, 12, 5), null);

  // And handing one back, the same gesture as a spent spell slot.
  assert.deepEqual(R.returnHitDie(ch, 8), { 8: 0 });
  assert.equal(R.returnHitDie(ch, 10), null, "nothing to hand back");
});

test("a long rest hands back half the pool, rounded down, minimum one", () => {
  assert.equal(R.hitDiceRegained(11), 5);
  assert.equal(R.hitDiceRegained(1), 1, "minimum one, never none");
  assert.equal(R.hitDiceRegained(2), 1);
  assert.equal(R.hitDiceRegained(0), 1);

  const ch = { ...R.blankCharacter(), level: 11, hp: 44, maxHp: 44,
    hitDice: "2d10 + 9d8", hitDiceUsed: { 10: 2, 8: 9 } };

  // Biggest die first: the d10s are worth more and are what anyone would choose back.
  const r = R.restoreHitDice(ch, 5);
  assert.deepEqual(r.hitDiceUsed, { 10: 0, 8: 6 });
  assert.deepEqual(r.back, [{ die: 10, n: 2 }, { die: 8, n: 3 }]);
  assert.equal(r.restored, 5);

  // Asking for more than are spent gives back what there is, and says so.
  const all = R.restoreHitDice({ ...ch, hitDiceUsed: { 8: 2 } }, 5);
  assert.equal(all.restored, 2);

  const long = R.restPreview(ch, { kind: "long" });
  assert.deepEqual(long.next.hitDiceUsed, { 10: 0, 8: 6 });
  const line = long.changes.find(c => /hit dice come back/i.test(c.label));
  assert.equal(line.detail, "2d10 + 3d8");
  assert.deepEqual([line.from, line.to], [0, 5]);

  // Nothing spent, nothing said — and a short rest never hands any back on its own.
  const fresh = { ...ch, hitDiceUsed: {} };
  assert.ok(!R.restPreview(fresh, { kind: "long" }).changes.some(c => /hit dice come back/i.test(c.label)));
  const short = R.restPreview(ch, { kind: "short" });
  assert.equal(short.next.hitDiceUsed, undefined);
  assert.match(short.changes.find(c => /hit dice/i.test(c.label)).detail, /0 of 11 left/);
});

// ── Spellcasting ────────────────────────────────────────────────────────
// CS-062 asks a rest to refresh slots, and it did not: five of the eight PCs cast, and every one of
// them long-rested still holding spent slots. These are the tests that would have caught it.

const caster = (over = {}) => ({ ...R.blankCharacter(), ...over,
  abilities: { ...R.blankCharacter().abilities, ...(over.abilities || {}) },
  spells: { ...R.blankCharacter().spells, ...(over.spells || {}) } });

test("a long rest brings every spent spell slot back", () => {
  const ch = caster({ level: 5, hp: 10, maxHp: 40, spells: { slots: {
    1: { max: 4, used: 4 }, 2: { max: 3, used: 1 }, 3: { max: 2, used: 0 },
  } } });

  const long = R.restPreview(ch, { kind: "long" });
  assert.equal(long.next.spells.slots[1].used, 0);
  assert.equal(long.next.spells.slots[2].used, 0);
  assert.equal(long.next.spells.slots[1].max, 4, "the pool itself is not touched");
  assert.ok(long.changes.some(c => /spell slots/i.test(c.label)));

  // A short rest leaves them alone for everyone but a pact caster.
  const short = R.restPreview(ch, { kind: "short" });
  assert.equal(short.next.spells, undefined);
  assert.ok(!short.changes.some(c => /spell slots/i.test(c.label)));

  // Nothing spent, nothing to say.
  const fresh = caster({ level: 5, spells: { slots: { 1: { max: 4, used: 0 } } } });
  assert.ok(!R.restPreview(fresh, { kind: "long" }).changes.some(c => /spell slots/i.test(c.label)));
});

test("Pact Magic slots come back on a short rest, and that is read out of the data", () => {
  assert.equal(R.slotResetFor(def("Warlock")), "s");
  assert.equal(R.slotResetFor(def("Wizard")), "l");
  assert.equal(R.slotResetFor(def("Paladin")), "l");
  assert.equal(R.classProgress(def("Warlock"), 5).slotsReset, "s");
  assert.equal(R.featurePlan([{ name: "Warlock", level: 5 }], DEFS).slotsReset, "s");

  const pact = caster({ level: 5, hp: 40, maxHp: 40,
    spells: { slotsReset: "s", slots: { 3: { max: 2, used: 2 } } } });
  assert.equal(R.restPreview(pact, { kind: "short" }).next.spells.slots[3].used, 0);
  // A long rest includes everything a short one gives, so they come back there too.
  assert.equal(R.restPreview(pact, { kind: "long" }).next.spells.slots[3].used, 0);
});

test("a spell save DC and attack bonus are per class, and are not the Verum DC", () => {
  // Level 5, Intelligence 18 (+4), Wisdom 14 (+2), proficiency +3.
  const ch = caster({ level: 5, abilities: { int: 18, wis: 14, dream: 16 } });
  assert.equal(R.proficiencyBonus(5), 3);
  assert.equal(R.spellSaveDC(ch, "int"), 15);        // 8 + 3 + 4
  assert.equal(R.spellAttackBonus(ch, "int"), 7);    // 3 + 4
  assert.equal(R.spellSaveDC(ch, "wis"), 13);

  // The campaign's own DC folds in Dream and the best of the six, so it is a different number and
  // must never be used for a published spell.
  assert.equal(R.verumDC(ch), 18);                   // 8 + 3 + 4 + 3
  assert.notEqual(R.verumDC(ch), R.spellSaveDC(ch, "int"));

  const plan = R.featurePlan([{ name: "Wizard", level: 3 }, { name: "Cleric", level: 2 }], DEFS);
  const rows = R.spellcasting(ch, plan);
  assert.deepEqual(rows.map(r => [r.className, r.ability, r.dc, r.attack]),
    [["Wizard", "int", 15, 7], ["Cleric", "wis", 13, 5]]);

  // A saveDc modifier reaches a class DC the same way it reaches the Verum DC.
  const blessed = caster({ level: 5, abilities: { int: 18 },
    modifiers: [{ target: "saveDc", amount: 1, reason: "a ring", active: true }] });
  assert.equal(R.spellSaveDC(blessed, "int"), 16);

  assert.equal(R.castingAbilityId("Intelligence"), "int");
  assert.equal(R.castingAbilityId("charisma"), "cha");
  assert.equal(R.castingAbilityId(""), "");
});

test("the four standings are tracked separately, and only one of them cannot be cast", () => {
  const book = [
    { id: "a", name: "Fire Bolt", level: 0, standing: "known" },
    { id: "b", name: "Shield", level: 1, standing: "prepared", duration: "1 round" },
    { id: "c", name: "Bless", level: 1, standing: "always", duration: "Concentration, up to 1 minute" },
    { id: "d", name: "Hellish Rebuke", level: 1, standing: "granted" },
    { id: "e", name: "Fireball", level: 3, standing: "known", ritual: "YES" },
  ];
  const ch = caster({ spells: { book } });
  const b = R.spellbook(ch);

  assert.deepEqual(b.levels.map(g => [g.level, g.spells.length]), [[0, 1], [1, 3], [3, 1]]);
  assert.deepEqual(b.levels[1].spells.map(s => s.name), ["Bless", "Hellish Rebuke", "Shield"]);
  assert.equal(b.counts.total, 5);
  assert.equal(b.counts.ready, 1, "cantrips and always-prepared are not today's decisions");
  assert.equal(b.counts.known, 2);
  assert.equal(b.counts.always, 1);
  assert.equal(b.counts.granted, 1);
  assert.equal(b.counts.concentration, 1);
  assert.equal(b.counts.rituals, 1);

  // A cantrip is always castable; a levelled spell still only known is not.
  assert.equal(R.spellCastable(book[0]), true);
  assert.equal(R.spellCastable(book[1]), true);
  assert.equal(R.spellCastable(book[2]), true);
  assert.equal(R.spellCastable(book[3]), true);
  assert.equal(R.spellCastable(book[4]), false);

  assert.equal(R.spellIsConcentration(book[2]), true);
  assert.equal(R.spellIsConcentration(book[1]), false);
  assert.equal(R.spellIsRitual(book[4]), true);
  assert.equal(R.spellIsRitual({ ritual: "no" }), false);
  assert.equal(R.spellIsRitual({}), false);

  assert.equal(R.inSpellbook(ch, "fireball"), true);
  assert.equal(R.inSpellbook(ch, "Counterspell"), false);
  // An unknown standing reads as known rather than as nothing.
  assert.equal(R.spellStanding({ standing: "nonsense" }), "known");
});

test("casting spends the slot you choose, which is all upcasting is", () => {
  const ch = caster({ spells: { slots: {
    1: { max: 4, used: 4 }, 2: { max: 3, used: 1 }, 3: { max: 2, used: 0 }, 5: { max: 1, used: 1 },
  } } });

  // A 1st-level spell can be paid for from 1, 2, 3 or 5 — and the engine says how many are left in
  // each, so the dialog can grey out the ones that cannot pay.
  assert.deepEqual(R.castingOptions(ch, 1).map(o => [o.level, o.left]),
    [[1, 0], [2, 2], [3, 2], [5, 0]]);
  assert.deepEqual(R.castingOptions(ch, 3).map(o => o.level), [3, 5]);
  assert.deepEqual(R.castingOptions(ch, 0), [], "a cantrip costs nothing");
  assert.deepEqual(R.castingOptions(ch, 9), []);

  const spent = R.spendSlot(ch, 2);
  assert.equal(spent.slots[2].used, 2);
  assert.equal(spent.slots[1].used, 4, "nothing else moves");
  assert.equal(R.spendSlot(ch, 1), null, "a slot that is gone cannot be spent");
  assert.equal(R.spendSlot(ch, 4), null, "a level with no slots cannot be spent");

  // The record a catalogue entry becomes: the fields the sheet reads, and not the prose.
  const rec = R.spellRecord({ name: "Fireball", level: 3, school: "Evocation",
    duration: "Instantaneous", text: "A long paragraph." }, "prepared");
  assert.equal(rec.id, "sp:fireball");
  assert.equal(rec.standing, "prepared");
  assert.equal(rec.text, undefined, "the rules text is read back from the catalogue, not copied");

  assert.deepEqual(R.diceInText("each creature takes 8d6 fire damage, or 8d6 again, plus 1d4"),
    ["8d6", "1d4"]);
  assert.deepEqual(R.diceInText(""), []);
});

// ── A bonus to every saving throw at once ───────────────────────────────
// Bless, a Paladin's aura, a Cloak of Protection: almost every save bonus in play is "+X to saving
// throws", not "+X to your Dexterity save", and an item can only say it this way (Juan, 2026-10-29).
test("a save bonus can be written once and reach all seven", () => {
  const base = pc({ level: 9, abilities: { dex: 16, wis: 14 }, saves: { dex: true } });
  assert.equal(R.saveTotal(base, "dex"), 7, "+3 Dexterity, +4 proficiency");
  assert.equal(R.saveTotal(base, "wis"), 2, "no proficiency there");

  const blessed = { ...base, modifiers: [
    { id: "m1", target: R.SAVE_ALL, amount: 2, reason: "Aura of Protection", rounds: null, active: true },
    { id: "m2", target: "save:dex", amount: 1, reason: "a ring", rounds: 10, active: true },
  ] };
  assert.equal(R.saveTotal(blessed, "dex"), 10, "both the blanket and the one");
  assert.equal(R.saveTotal(blessed, "wis"), 4, "the blanket alone");
  assert.equal(R.saveTotal(blessed, "dream"), 2, "and Dream is a save like the others");

  // The one save first, then the blanket — the order the number, its tooltip and the roll's
  // breakdown all read, because they ask the same function.
  assert.deepEqual(R.saveContributions(blessed, "dex").map(c => [c.reason, c.amount]),
    [["a ring", 1], ["Aura of Protection", 2]]);
  assert.deepEqual(R.saveContributions(blessed, "wis").map(c => c.reason), ["Aura of Protection"]);

  // It expires like anything else with rounds on it, and nothing else does.
  const { list } = R.tickTimed(blessed.modifiers, 1);
  assert.equal(list.find(m => m.id === "m1").rounds, null);
  assert.equal(list.find(m => m.id === "m2").rounds, 9);

  // An ITEM can say it too, which is the half that was impossible before: equipping a cloak moves
  // every save, and the breakdown carries the cloak's own name.
  const cloaked = pc({ level: 9, abilities: { dex: 16 }, saves: { dex: true },
    equipment: { back: { name: "Cloak of Protection", equipped: true,
      effects: [{ target: R.SAVE_ALL, amount: 1 }] } } });
  assert.equal(R.saveTotal(cloaked, "dex"), 8);
  assert.equal(R.saveTotal(cloaked, "cha"), 1);
  assert.equal(R.saveContributions(cloaked, "cha")[0].reason, "Cloak of Protection");
});

// ── An effect whose amount is derived ───────────────────────────────────
// "A bonus equal to my Charisma modifier." "Twice my proficiency bonus." (Juan, 2026-10-29.) Almost
// every real bonus is one of those rather than a number worked out once — and a number worked out
// once is wrong the moment the score behind it moves.
test("an effect can be worth an ability modifier or a proficiency bonus, times a multiplier", () => {
  const pal = pc({ level: 9, abilities: { cha: 18, con: 14 },
    saves: { cha: true }, savesFromClass: ["wis", "cha"] });
  assert.equal(R.proficiencyBonus(pal.level), 4);

  const aura = { id: "m1", target: R.SAVE_ALL, from: "cha", times: 1,
    reason: "Aura of Protection", rounds: null, active: true };
  assert.equal(R.modifierAmount(pal, aura), 4, "Charisma 18 is +4");
  assert.equal(R.derivationLabel(aura), "your Charisma modifier");

  const twicePb = { ...aura, id: "m2", from: "prof", times: 2, reason: "a seal's reduction" };
  assert.equal(R.modifierAmount(pal, twicePb), 8);
  assert.equal(R.derivationLabel(twicePb), "twice your proficiency bonus");
  assert.equal(R.derivationLabel({ ...twicePb, times: 0.5 }), "half your proficiency bonus");

  // Halves round down, 5e's rule everywhere.
  assert.equal(R.modifierAmount({ ...pal, level: 5 }, { from: "prof", times: 0.5 }), 1, "half of +3");
  assert.equal(R.modifierAmount(pal, { from: "prof", times: 0.5 }), 2, "half of +4");

  // It reaches every total through activeModifiers, so nothing else had to learn what `from` means.
  const blessed = { ...pal, modifiers: [aura] };
  assert.equal(R.saveTotal(blessed, "con"), 6, "+2 Constitution, +4 from the aura");
  assert.equal(R.saveTotal(blessed, "cha"), 12, "+4 Charisma, +4 proficiency, +4 from the aura");
  assert.equal(R.contributions(R.activeModifiers(blessed), R.SAVE_ALL)[0].amount, 4);
  assert.equal(R.contributions(R.activeModifiers(blessed), R.SAVE_ALL)[0].from, "cha");

  // It FOLLOWS the score: raise the Charisma and the aura rises with it, which is the whole point.
  const ascended = { ...blessed, abilities: { ...blessed.abilities, cha: 20 } };
  assert.equal(R.saveTotal(ascended, "con"), 7);
  // Including a flat effect on that ability — a worn belt counts.
  const belted = { ...blessed, modifiers: [aura,
    { id: "m3", target: "ability:cha", amount: 2, reason: "a belt", rounds: null, active: true }] };
  assert.equal(R.saveTotal(belted, "con"), 7, "Charisma 20 through the belt is +5");

  // And it TERMINATES, which is the part that could have gone wrong: a derivation is measured
  // against the scores minus anything itself derived, so neither of these loops.
  const circular = { ...pal, modifiers: [
    { id: "a", target: "ability:cha", from: "cha", times: 1, reason: "a strange curse", active: true },
    { id: "b", target: "save:all", from: "cha", times: 1, reason: "the aura", active: true },
  ] };
  assert.equal(R.abilityScore(circular, "cha"), 22, "18 + its own +4, once");
  assert.equal(R.saveTotal(circular, "con"), 6, "the aura still reads the plain +4, not the +6");

  // A record with no `from` is untouched, and an unknown source is worth nothing.
  assert.equal(R.modifierAmount(pal, { amount: 3 }), 3);
  assert.equal(R.modifierAmount(pal, { from: "nonsense", times: 2 }), 0);
  assert.equal(R.derivationLabel({ amount: 3 }), "");
});

// An ITEM's effects take a derived amount the same way (Juan, 2026-10-30) — which is the half that
// needed care, because a derived effect carries no amount and the old filter threw away anything
// worth zero.
test("a worn item's effect can be derived too, and only while it is worn", () => {
  const cloak = { name: "Cloak of the Sworn", equipped: true,
    effects: [{ target: R.SAVE_ALL, from: "prof", times: 2 }, { target: "ac", amount: 1 }] };
  const pal = pc({ level: 9, abilities: { cha: 18 }, equipment: { back: cloak } });
  assert.equal(R.proficiencyBonus(pal.level), 4);

  // It survives the list at all, which it did not before.
  assert.deepEqual(R.itemEffectList(cloak).map(e => [e.target, e.amount, e.from || "", e.times || 0]),
    [["save:all", 0, "prof", 2], ["ac", 1, "", 0]]);

  assert.equal(R.saveTotal(pal, "con"), 8, "+8 from twice the proficiency bonus");
  assert.equal(R.armorClass(pal), 11);
  const fx = R.contributions(R.activeModifiers(pal), R.SAVE_ALL)[0];
  assert.equal(fx.amount, 8);
  assert.equal(fx.reason, "Cloak of the Sworn", "named by the item, as every item effect is");
  assert.equal(R.derivationShort(fx), "2×PB");
  assert.equal(R.derivationShort({ from: "cha" }), "Cha");
  assert.equal(R.derivationShort({ from: "prof", times: 0.5 }), "½×PB");

  // Take it off and both go, derived or not.
  const off = pc({ level: 9, equipment: { back: { ...cloak, equipped: true, requiresAttunement: true } } });
  assert.equal(R.saveTotal(off, "con"), 0, "it needs attunement and has none");

  // And a derived item effect is excluded from what another derivation reads, exactly as a written
  // one is — so an item worth "your Charisma" cannot feed an effect worth "your Charisma".
  const odd = pc({ level: 9, abilities: { cha: 18 },
    equipment: { back: { name: "Odd cloak", equipped: true,
      effects: [{ target: "ability:cha", from: "cha", times: 1 }] } },
    modifiers: [{ id: "m", target: "save:all", from: "cha", times: 1, reason: "aura", active: true }] });
  assert.equal(R.saveTotal(odd, "con"), 4, "the aura reads the plain +4, not the cloak's doubling");
});

// ── Save proficiency has two sources ────────────────────────────────────
// A class grants two and nothing else could, so Resilient, an ancestry, a Grimm or a DM's word had
// nowhere to go — and a hand-set one was wiped the next time the class list changed.
test("a save proficiency can be granted by the class or set by hand, and they survive each other", () => {
  const fighter = pc({ level: 9, abilities: { con: 14 }, savesFromClass: ["str", "con"] });
  assert.equal(R.saveProficient(fighter, "con"), true);
  assert.equal(R.saveProficient(fighter, "wis"), false);
  assert.equal(R.saveTotal(fighter, "con"), 6, "+2 Constitution, +4 proficiency");
  assert.equal(R.saveTotal(fighter, "wis"), 0);

  // Resilient (Wisdom): the class never granted it, so it is a hand-set true.
  const resilient = { ...fighter, saves: { wis: true } };
  assert.equal(R.saveProficient(resilient, "wis"), true);
  assert.equal(R.saveTotal(resilient, "wis"), 4);
  assert.equal(R.saveProficiencySource(resilient, "wis"), "hand");
  assert.equal(R.saveProficiencySource(resilient, "con"), "class");

  // And the other direction: one the class granted, taken away by hand.
  const cursed = { ...fighter, saves: { con: false } };
  assert.equal(R.saveProficient(cursed, "con"), false);
  assert.equal(R.saveTotal(cursed, "con"), 2);
  assert.equal(R.saveProficiencySource(cursed, "con"), "removed");

  // Absent means "whatever the class says", so a class change moves it and the hand-set one stays.
  const reclassed = { ...resilient, savesFromClass: ["dex", "int"] };
  assert.equal(R.saveProficient(reclassed, "con"), false, "the old class's is gone");
  assert.equal(R.saveProficient(reclassed, "dex"), true, "the new class's is here");
  assert.equal(R.saveProficient(reclassed, "wis"), true, "and Resilient survived it");

  // A sheet saved before the split has its class's saves in `saves` and no list beside them —
  // read exactly as they always were.
  const old = pc({ level: 9, saves: { str: true, con: true } });
  assert.equal(R.saveProficient(old, "con"), true);
  assert.equal(R.saveProficient(old, "wis"), false);
  assert.equal(R.saveProficiencySource(old, "con"), "hand");
  assert.deepEqual(R.blankCharacter().savesFromClass, []);
});

// ── A bonus to every check, and to every skill ──────────────────────────
// The same gap on the other side of the sheet, and the distinction 5e makes: a SKILL check is an
// ABILITY check, so `check:all` reaches the skills and `skill:all` stops at them.
test("a check bonus reaches the skills; a skill bonus does not reach the checks", () => {
  const base = pc({ level: 9, abilities: { dex: 16, int: 14 }, skills: { stealth: 1, arcana: 2 } });
  assert.equal(R.abilityCheckTotal(base, "dex"), 3);
  assert.equal(R.skillTotal(base, "stealth"), 7, "+3 Dexterity, +4 proficiency");
  assert.equal(R.skillTotal(base, "arcana"), 10, "+2 Intelligence, +8 expertise");

  const guided = { ...base, modifiers: [
    { id: "m1", target: R.CHECK_ALL, amount: 2, reason: "Guidance", rounds: 10, active: true },
    { id: "m2", target: R.SKILL_ALL, amount: 1, reason: "Gloves", rounds: null, active: true },
    { id: "m3", target: "skill:stealth", amount: 3, reason: "a cloak", rounds: null, active: true },
  ] };
  assert.equal(R.abilityCheckTotal(guided, "dex"), 5, "the check blanket only");
  assert.equal(R.skillTotal(guided, "stealth"), 13, "7 + 3 + 1 + 2");
  assert.equal(R.skillTotal(guided, "arcana"), 13, "10 + 1 + 2");
  assert.equal(R.passiveScore(guided, "perception"), 13, "a passive is 10 + the skill");

  // What it must NOT reach: the saves, the spell DCs, the attack bonus and the ability score.
  assert.equal(R.saveTotal(guided, "dex"), 3, "a check bonus is not a save bonus");
  assert.equal(R.abilityScore(guided, "dex"), 16);
  assert.equal(R.abilityModifier(guided, "dex"), 3);
  assert.equal(R.verumDC(guided), 8 + 4 + 3 + 0);

  // Initiative IS a Dexterity check, so it does take the check blanket.
  assert.equal(R.initiative(guided), 5);
  assert.equal(R.initiative(base), 3);

  // The order the number, the tooltip and the roll all read: this skill, every skill, every check.
  assert.deepEqual(R.skillContributions(guided, "stealth").map(c => [c.reason, c.amount]),
    [["a cloak", 3], ["Gloves", 1], ["Guidance", 2]]);
  assert.deepEqual(R.abilityCheckContributions(guided).map(c => c.reason), ["Guidance"]);

  // And Guidance runs out like anything else with rounds on it.
  const { list, ended } = R.tickTimed(guided.modifiers, 1);
  assert.equal(list.find(m => m.id === "m1").rounds, 9);
  assert.deepEqual(ended, []);
  assert.equal(R.skillTotal({ ...guided, modifiers: list.map(m => m.id === "m1" ? { ...m, active: false } : m) },
    "arcana"), 11, "once Guidance is gone, the gloves alone");
});

// ── Defences and the Absolute ───────────────────────────────────────────
// Transcribed from Homebrew/Rulesets/Absolute Damage.md, which is the owning note: resistance
// halves ordinary damage and SUBTRACTS 2 x the defender's proficiency bonus from Absolute damage;
// immunity negates the ordinary and subtracts 4 x PB; vulnerability doubles either; Void and
// All-Mighty are born Absolute and irresistible.
const resistant = (type, over = {}) => pc({ level: 9, defences: { [type]: { standing: "resistant", why: "test" } }, ...over });

test("the sixteen types each carry their Absolute name", () => {
  assert.equal(R.DAMAGE_TYPES.length, 16);
  assert.equal(R.damageTypeName("fire"), "Fire");
  assert.equal(R.damageTypeName("fire", true), "Infernal");
  assert.equal(R.damageTypeName("slashing", true), "Vorpal");
  // Born Absolute: there is no gentler name to fall back to, with or without the flag.
  assert.equal(R.damageTypeName("void"), "Void");
  assert.equal(R.damageTypeName("all-mighty", false), "All-Mighty");
  assert.equal(R.damageTypeName("nonsense", true), "");
});

test("ordinary damage: resistance halves, immunity negates, vulnerability doubles", () => {
  assert.equal(R.mitigate(resistant("fire"), 21, { type: "fire" }).dealt, 10, "halving rounds down");
  assert.equal(R.mitigate(resistant("fire"), 21, { type: "cold" }).dealt, 21, "another type is untouched");
  assert.equal(R.mitigate(resistant("fire"), 21, {}).dealt, 21, "no type named, nothing applied");

  const immune = pc({ level: 9, defences: { poison: { standing: "immune" } } });
  assert.equal(R.mitigate(immune, 30, { type: "poison" }).dealt, 0);
  assert.equal(R.mitigate(immune, 30, { type: "poison" }).applied, "negated");

  const weak = pc({ level: 9, defences: { radiant: { standing: "vulnerable" } } });
  assert.equal(R.mitigate(weak, 12, { type: "radiant" }).dealt, 24);
});

test("Absolute damage: resistance subtracts 2 x PB, immunity 4 x PB, never below zero", () => {
  // The worked example from the note, at a defender with proficiency +4: a 70-point seal against
  // fire resistance deals 35 at Rank III and 62 at Rank IV.
  const fiend = resistant("fire");
  assert.equal(R.proficiencyBonus(fiend.level), 4);
  assert.equal(R.mitigate(fiend, 70, { type: "fire" }).dealt, 35);
  const abs = R.mitigate(fiend, 70, { type: "fire", absolute: true });
  assert.equal(abs.dealt, 62);
  assert.equal(abs.by, 8);
  assert.equal(abs.name, "Infernal");
  assert.equal(abs.applied, "reduced");

  // It scales with the DEFENDER, not the attack: the same resistance at level 17 takes 12 off.
  assert.equal(R.absoluteReduction(pc({ level: 17 }), "resistant"), 12);
  assert.equal(R.absoluteReduction(pc({ level: 17 }), "immune"), 24);
  assert.equal(R.absoluteReduction(pc({ level: 9 }), "vulnerable"), 0);

  // Immunity stops negating and starts subtracting — and never goes below zero.
  const immune = pc({ level: 9, defences: { necrotic: { standing: "immune" } } });
  assert.equal(R.mitigate(immune, 30, { type: "necrotic", absolute: true }).dealt, 14);
  assert.equal(R.mitigate(immune, 10, { type: "necrotic", absolute: true }).dealt, 0);

  // Vulnerability was never a defence, so the Absolute rules leave it exactly as it was.
  const weak = pc({ level: 9, defences: { cold: { standing: "vulnerable" } } });
  assert.equal(R.mitigate(weak, 12, { type: "cold", absolute: true }).dealt, 24);
});

test("Void and All-Mighty are irresistible, and a defence against them is kept and worth nothing", () => {
  const warded = pc({ level: 17, defences: {
    void: { standing: "immune", why: "a god's own ward" },
    "all-mighty": { standing: "resistant" },
  } });
  const v = R.mitigate(warded, 40, { type: "void" });
  assert.equal(v.dealt, 40, "nothing resists, reduces or absorbs it");
  assert.equal(v.absolute, true, "born Absolute without being told");
  assert.equal(v.applied, "irresistible");
  assert.equal(R.mitigate(warded, 40, { type: "all-mighty" }).dealt, 40);
  // The record survives, because it is still true of the character — the sheet says it does
  // nothing rather than refusing to hold it.
  assert.equal(R.defence(warded, "void").standing, "immune");
  assert.equal(R.defenceList(warded).length, 2);

  // "Ignores resistance": the halving before Rank IV, the reduction after it.
  const fiend = resistant("fire");
  assert.equal(R.mitigate(fiend, 70, { type: "fire", ignoresResistance: true }).dealt, 70);
  assert.equal(R.mitigate(fiend, 70, { type: "fire", absolute: true, ignoresResistance: true }).dealt, 70);
});

test("a defence is tolerant of how it was written, and strict about what it means", () => {
  // A bare string is a standing, and a map keyed by type is a sheet saved before a defence could
  // run out — both are still read, and both come back as lasting records.
  const terse = pc({ defences: { fire: "resistant" } });
  assert.equal(R.defence(terse, "fire").standing, "resistant");
  assert.equal(R.defence(terse, "fire").rounds, null);
  assert.equal(R.defence(terse, "FIRE").standing, "resistant", "the type id is case-insensitive");
  assert.deepEqual(R.defenceRecords(pc({ defences: { cold: { standing: "immune", why: "a ward" } } })),
    [{ id: "d:cold", type: "cold", standing: "immune", why: "a ward", rounds: null, active: true }]);
  // Anything that is not one of the three standings is not a defence.
  assert.equal(R.defence(pc({ defences: { fire: { standing: "immunish" } } }), "fire"), null);
  assert.equal(R.defence(pc({ defences: [{ id: "x", type: "nonsense", standing: "immune" }] }), "nonsense"), null);
  assert.equal(R.defence(pc(), "fire"), null);
  assert.deepEqual(R.defenceList(pc()), []);
});

// ── A defence that runs out ─────────────────────────────────────────────
// Absorb Elements, a Rage, a potion, a Grimm's gift: a resistance can be borrowed for a few rounds,
// and it lands ON TOP of what the character already is. So defences are records on the same clock
// as every other timed thing, and more than one can touch the same damage type.
test("a borrowed defence counts down, and several on one type resolve to one answer", () => {
  const ch = pc({ level: 9, defences: [
    { id: "a", type: "fire", standing: "resistant", why: "Tiefling", rounds: null, active: true },
    { id: "b", type: "fire", standing: "resistant", why: "Absorb Elements", rounds: 1, active: true },
    { id: "c", type: "cold", standing: "immune", why: "a potion", rounds: 10, active: true },
    { id: "d", type: "radiant", standing: "vulnerable", why: "a curse", rounds: null, active: true },
    { id: "e", type: "radiant", standing: "resistant", why: "a ward", rounds: 3, active: true },
  ] });

  // Multiple instances of one standing count as one — three sources of fire resistance is still half.
  assert.equal(R.defence(ch, "fire").standing, "resistant");
  assert.equal(R.mitigate(ch, 21, { type: "fire" }).dealt, 10);
  // The chip shows the shortest fuse among the records that decided it, because when THAT runs out
  // the answer may change — here it does not, since the Tiefling's own resistance is lasting.
  assert.equal(R.defence(ch, "fire").rounds, 1);
  assert.equal(R.defence(ch, "fire").temporary, false, "one of the two is simply true of them");
  assert.equal(R.defence(ch, "cold").temporary, true);

  // A resistance and a vulnerability on one type cancel: the damage lands whole, and the sheet says
  // which it was rather than quietly doing nothing.
  const rad = R.defence(ch, "radiant");
  assert.equal(rad.standing, "none");
  assert.equal(rad.cancelled, true);
  const m = R.mitigate(ch, 12, { type: "radiant" });
  assert.equal(m.dealt, 12);
  assert.equal(m.applied, "cancelled");
  assert.match(R.mitigationLine(m), /cancel/);

  // Immunity beats both, however they were written.
  const warded = pc({ defences: [
    { id: "a", type: "fire", standing: "vulnerable", active: true },
    { id: "b", type: "fire", standing: "resistant", active: true },
    { id: "c", type: "fire", standing: "immune", rounds: 2, active: true },
  ] });
  assert.equal(R.defence(warded, "fire").standing, "immune");
  assert.equal(R.mitigate(warded, 30, { type: "fire" }).dealt, 0);

  // One confirmed round: Absorb Elements ends, the potion counts down, the Tiefling is unchanged —
  // the same tick the modifiers, the actions, the grants and the Inspiration dice run on.
  const { list, ended } = R.tickTimed(R.defenceRecords(ch), 1);
  assert.deepEqual(ended.map(r => r.id), ["b"]);
  assert.equal(list.find(r => r.id === "c").rounds, 9);
  assert.equal(list.find(r => r.id === "a").rounds, null);

  // And once it has gone, the character is still resistant — which is the whole reason these are
  // records rather than one standing per type.
  const after = pc({ level: 9, defences: list.filter(r => r.active !== false) });
  assert.equal(R.defence(after, "fire").standing, "resistant");
  assert.equal(R.defence(after, "fire").rounds, null);
  assert.equal(R.defenceRecords(after).length, 4);

  // The types a picker offers: one row per type, each carrying its resolved answer.
  // In the order the sixteen are written, not the order they were added.
  assert.deepEqual(R.defenceTypes(ch).map(t => [t.id, t.standing]),
    [["cold", "immune"], ["fire", "resistant"], ["radiant", "none"]]);
});

test("typed damage meets the defences before hit points, temporary ones included", () => {
  const ch = resistant("fire", { hp: 94, maxHp: 94, tempHp: 10 });
  // 50 fire against resistance is 25 landing: the temporary pool absorbs 10 of THAT, and the
  // half-maximum Wound trigger reads what landed rather than what was rolled.
  const r = R.applyDamage(ch, 50, { type: "fire" });
  assert.equal(r.mitigation.dealt, 25);
  assert.equal(r.absorbed, 10);
  assert.equal(r.hp, 79);
  assert.equal(r.tempHp, 0);
  assert.deepEqual(r.woundTriggers, [], "25 is not half of 94");
  assert.equal(r.concentrationDC, 12, "10 or half the damage that landed");

  // Untyped, the same blow is the whole 50 — which fires the trigger it always did.
  const raw = R.applyDamage(ch, 50);
  assert.equal(raw.hp, 54);
  assert.deepEqual(raw.woundTriggers, ["halfMaxHp"]);
  assert.equal(raw.mitigation.applied, "none");

  // Immunity to the ordinary form means a hit that changes nothing at all.
  const immune = pc({ hp: 40, maxHp: 40, defences: { poison: { standing: "immune" } } });
  assert.equal(R.applyDamage(immune, 18, { type: "poison" }).hp, 40);

  // And the line the table reads afterwards names the form, not the type.
  assert.match(R.mitigationLine(R.mitigate(resistant("fire"), 70, { type: "fire", absolute: true })),
    /Infernal/);
  assert.equal(R.mitigationLine(R.mitigate(pc(), 10, {})), "", "nothing to say about untyped damage");
});

// ── Inspiration ─────────────────────────────────────────────────────────
// A pool of dice rather than one token: a d4 of Bless, a Bard's d8 and a DM's "have a d6" are the
// same act at this table. Each die is the same shape as a modifier, so it keeps the same clock.
test("inspiration is a pool, and the die about to run out is spent first", () => {
  const ch = pc({ inspiration: [
    { id: "a", die: "d6", rounds: null, why: "a DM's nod", active: true },
    { id: "b", die: "d6", rounds: 3, why: "Bless", active: true },
    { id: "c", die: "d6", rounds: 1, why: "Guidance", active: true },
    { id: "d", die: "d8", rounds: null, why: "Bardic Inspiration", active: true },
    { id: "e", die: "d4", rounds: 2, active: false },
  ] });
  assert.equal(R.inspirationHeld(ch).length, 4, "an inactive die is not held");
  assert.equal(R.inspirationOf(ch, "d6").length, 3);
  assert.equal(R.inspirationNext(ch, "d6").id, "c", "the shortest fuse goes first");
  assert.equal(R.inspirationNext(ch, "d8").id, "d", "until used, when that is all there is");
  assert.equal(R.inspirationNext(ch, "d12"), null);
  assert.deepEqual(R.INSPIRATION_DICE, ["d4", "d6", "d8", "d10", "d12", "d20"]);

  // One confirmed round: Guidance ends, Bless counts down, the DM's nod is untouched.
  const { list, ended } = R.tickTimed(ch.inspiration, 1);
  assert.deepEqual(ended.map(d => d.id), ["c"]);
  assert.equal(list.find(d => d.id === "b").rounds, 2);
  assert.equal(list.find(d => d.id === "a").rounds, null);
  assert.equal(R.inspirationHeld({ inspiration: list }).length, 3);
});

// ── What somebody else's seal is doing to you ───────────────────────────
// `granted` is hung on the character from OUTSIDE the sheet — the rows are the server's — and the
// engine has to treat them as first-class modifiers without any of it reaching the player's JSON.
const granted = rows => ({ ...R.blankCharacter(), ac: 10, granted: rows });

test("a granted effect counts exactly as a written one, and says who cast it", () => {
  const ch = granted([{ id: 7, label: "Bless", player: "Salomon", formula: "", target: "ac",
    amount: 2, rounds: 10 }]);
  assert.equal(R.armorClass(ch), 12);

  // It is a real contribution, and the breakdown names the seal and the caster — the whole reason
  // the feature is worth having is that six weeks later somebody can say where the +2 came from.
  const [c] = R.contributions(R.activeModifiers(ch), "ac");
  assert.equal(c.amount, 2);
  assert.equal(c.reason, "Bless — Salomon");
  assert.equal(c.source, "granted");

  // And it is NOT in the sheet: nothing here was written into `modifiers`, which is what keeps one
  // player's cast from racing another player's autosave.
  assert.deepEqual(ch.modifiers, []);
});

test("a granted effect is marked apart from a written one and from an item's", () => {
  const [g] = R.grantedEffects(granted([{ id: 3, label: "Aid", target: "maxHp", amount: 5 }]));
  assert.equal(g.id, "gr:3");
  assert.equal(g.grantedId, 3);
  assert.ok(R.isGrantedModifier(g));
  assert.ok(!R.isItemModifier(g));
  // `rounds` absent means it stands until somebody drops it, the same as a written effect's null.
  assert.equal(g.rounds, null);
});

test("a granted amount is flat, so a derivation reads it but never re-derives it", () => {
  // The caster's "twice my proficiency bonus" was resolved to 6 at the cast. On the recipient it is
  // a 6 — not twice THEIR proficiency bonus — and it counts toward what a derivation measures.
  const ch = { ...granted([{ id: 1, label: "Gate of Caelum", player: "Salomon",
    formula: "twice your proficiency bonus", target: "ability:cha", amount: 6 }]),
    level: 1, abilities: { ...R.blankCharacter().abilities, cha: 10 },
    modifiers: [{ id: "m", target: "saveDc", from: "cha", times: 1, active: true }] };

  // Charisma 10 + a granted 6 is 16, a +3 modifier — and the derived effect reads that 3.
  assert.equal(R.abilityModifier(ch, "cha"), 3);
  assert.equal(R.modifierAmount(ch, ch.modifiers[0]), 3);
  // The formula travels with it so the row can still explain itself.
  assert.ok(R.grantedEffects(ch)[0].reason.includes("twice your proficiency bonus"));
});

test("granted effects ride the same blanket targets as everything else", () => {
  // Bless is one row, not seven: a seal grants "all saving throws" the same way a cloak does.
  const ch = granted([{ id: 9, label: "Bless", player: "Zeke", target: R.SAVE_ALL, amount: 2 }]);
  for (const id of R.STANDARD_ABILITIES)
    assert.equal(R.saveTotal(ch, id), R.saveTotal({ ...ch, granted: [] }, id) + 2);
});

test("a character with nothing granted is exactly the character it was", () => {
  const bare = R.blankCharacter();
  assert.deepEqual(R.grantedEffects(bare), []);
  assert.equal(R.armorClass({ ...bare, granted: undefined }), R.armorClass(bare));
});

// ── the other four kinds, where each one lands ──────────────────────────
test("a granted resistance reads as a defence and is NOT the character's own", () => {
  const ch = granted([{ id: 4, kind: "defence", label: "Kindled", player: "Salomon",
    payload: { dtype: "fire", standing: "resistant" }, rounds: 10 }]);
  assert.equal(R.defence(ch, "fire").standing, "resistant");
  assert.equal(R.defenceList(ch).length, 1);

  // ⚠️ THE TRAP CS-104 EXISTS TO CLOSE, with a second door. `ownDefenceRecords` is what every write
  // back to the sheet goes through; if a granted defence appeared in it, the player's next edit
  // would copy it onto their own sheet, where it would outlive the seal and nobody could remove it.
  assert.deepEqual(R.ownDefenceRecords(ch), []);
});

test("a granted Action is counted and drawn exactly like one of your own", () => {
  const base = R.turnAllowance(R.blankCharacter());
  assert.equal(base.action, 1);
  assert.equal(base.reaction, 1);

  const ch = granted([{ id: 5, kind: "turn", label: "Hasted", player: "Zeke",
    payload: { turnKind: "action", n: 1 }, rounds: 10 }]);
  assert.equal(R.turnAllowance(ch).action, 2);
  assert.equal(R.turnAllowance(ch).reaction, 1);
  // And the tracker draws the same list the allowance counted, or a pip would have no × .
  assert.equal(R.allTurnGrants(ch).length, 1);
  assert.equal(R.allTurnGrants(ch)[0].source, "granted");
});

test("a granted turn names a real cost, and junk is dropped rather than counted", () => {
  const junk = granted([{ id: 6, kind: "turn", payload: { turnKind: "interlude", n: 1 } }]);
  assert.deepEqual(R.grantedTurns(junk), []);
  assert.equal(R.turnAllowance(junk).action, 1);
});

test("healing and temp HP are offered, never merged — nothing about the sheet moves on its own", () => {
  const ch = granted([
    { id: 7, kind: "heal", label: "Mercy", player: "Zeke", payload: { dice: "3d8" } },
    { id: 8, kind: "tempHp", label: "Ward", player: "Zeke", payload: { dice: "2d6" } },
  ]);
  assert.equal(R.pendingGrants(ch).length, 2);
  // They are not modifiers, not defences and not actions: the sheet is untouched until the player
  // presses the button, because a heal is a choice about when and temp HP is a choice about whether.
  assert.deepEqual(R.grantedEffects(ch), []);
  assert.deepEqual(R.grantedDefences(ch), []);
  assert.deepEqual(R.grantedTurns(ch), []);
  assert.equal(R.armorClass(ch), 10);
  assert.equal(ch.hp, R.blankCharacter().hp);
  assert.equal(ch.tempHp, 0);
});

// ── Advantage ───────────────────────────────────────────────────────────
test("granted advantage is pointed at a modifier target, and junk is not advantage", () => {
  const ch = granted([
    { id: 1, kind: "advantage", target: "skill:perception", label: "Kindled", player: "Salomon" },
    { id: 2, kind: "advantage", target: "vibes", label: "Nonsense" },
  ]);
  const adv = R.grantedAdvantage(ch);
  assert.equal(adv.length, 1);
  assert.equal(adv[0].target, "skill:perception");
  assert.equal(adv[0].why, "Kindled — Salomon");
  assert.equal(adv[0].grantedId, 1);
});

test("a roll answers to every scope it is in, and to no others", () => {
  const perception = granted([{ id: 1, kind: "advantage", target: "skill:perception", label: "A" }]);
  // The skill it names...
  assert.equal(R.advantageOn(perception, R.ADVANTAGE_SCOPES.skill("perception")).length, 1);
  // ...and not another skill, nor a save, nor an attack.
  assert.equal(R.advantageOn(perception, R.ADVANTAGE_SCOPES.skill("stealth")).length, 0);
  assert.equal(R.advantageOn(perception, R.ADVANTAGE_SCOPES.save("wis")).length, 0);
  assert.equal(R.advantageOn(perception, R.ADVANTAGE_SCOPES.attack()).length, 0);
});

test("a blanket reaches every roll under it, the way a blanket modifier does", () => {
  const everyCheck = granted([{ id: 1, kind: "advantage", target: R.CHECK_ALL, label: "Guidance" }]);
  assert.equal(R.advantageOn(everyCheck, R.ADVANTAGE_SCOPES.skill("stealth")).length, 1);
  assert.equal(R.advantageOn(everyCheck, R.ADVANTAGE_SCOPES.ability("str")).length, 1);
  // Initiative is a Dexterity check, so it is under that blanket too.
  assert.equal(R.advantageOn(everyCheck, R.ADVANTAGE_SCOPES.initiative()).length, 1);
  // A saving throw is not a check, and never has been.
  assert.equal(R.advantageOn(everyCheck, R.ADVANTAGE_SCOPES.save("dex")).length, 0);

  const everySave = granted([{ id: 2, kind: "advantage", target: R.SAVE_ALL, label: "Aura" }]);
  for (const id of R.STANDARD_ABILITIES)
    assert.equal(R.advantageOn(everySave, R.ADVANTAGE_SCOPES.save(id)).length, 1);
  assert.equal(R.advantageOn(everySave, R.ADVANTAGE_SCOPES.skill("arcana")).length, 0);
});

test("a spell attack is an attack, but an attack is not a spell attack", () => {
  const anyAttack = granted([{ id: 1, kind: "advantage", target: "attack", label: "A" }]);
  assert.equal(R.advantageOn(anyAttack, R.ADVANTAGE_SCOPES.attack()).length, 1);
  assert.equal(R.advantageOn(anyAttack, R.ADVANTAGE_SCOPES.spellAttack()).length, 1);

  // The spell-specific one does NOT lift a bow — the same distinction CS-090 draws for the bonus.
  const spellOnly = granted([{ id: 2, kind: "advantage", target: "spellAttack", label: "B" }]);
  assert.equal(R.advantageOn(spellOnly, R.ADVANTAGE_SCOPES.spellAttack()).length, 1);
  assert.equal(R.advantageOn(spellOnly, R.ADVANTAGE_SCOPES.attack()).length, 0);
});

test("advantage is not a modifier and changes no total anywhere", () => {
  const ch = granted([{ id: 1, kind: "advantage", target: "ac", label: "A" }]);
  assert.equal(R.armorClass(ch), 10);
  assert.deepEqual(R.grantedEffects(ch), []);
  assert.deepEqual(R.pendingGrants(ch), []);
  assert.deepEqual(R.grantedTurns(ch), []);
});

// ── Bundles, and the player's own advantage (CS-112) ────────────────────
// A Rage is the fixture, because it is what the table actually asked for: a damage bonus, three
// resistances and advantage on two scopes — six rows across two stores, one of which could not be
// written at all before this.
const RAGE = {
  id: "b:rage", name: "Rage", rounds: 10,
  effects: [
    { kind: "modifier", target: "damage", amount: 3 },
    { kind: "defence", dtype: "bludgeoning", standing: "resistant" },
    { kind: "defence", dtype: "piercing", standing: "resistant" },
    { kind: "defence", dtype: "slashing", standing: "resistant" },
    { kind: "advantage", target: "ability:str" },
    { kind: "advantage", target: "save:str" },
  ],
};
// What app.js does when a bundle is applied, kept in one place so the tests exercise the real
// engine rather than a convenient paraphrase of it.
let n = 0;
const mk = () => `t${++n}`;
function applyBundle(ch, bundle, group = "bnd:t") {
  const rows = R.bundleRows(ch, bundle, group, mk);
  return { ...ch,
    modifiers: [...(ch.modifiers || []), ...rows.modifiers],
    defences: [...R.ownDefenceRecords(ch), ...rows.defences] };
}

test("a player's own advantage is read, scoped, and is not a number", () => {
  const ch = pc({ modifiers: [
    { id: "m1", kind: "advantage", target: "save:str", reason: "Rage", rounds: 10 },
    { id: "m2", kind: "advantage", target: "vibes", reason: "Nonsense" },
  ] });
  const own = R.ownAdvantage(ch);
  assert.equal(own.length, 1);                       // junk target dropped, as a grant's is
  assert.equal(own[0].target, "save:str");
  assert.equal(own[0].why, "Rage");
  assert.equal(own[0].source, "own");
  assert.equal(own[0].modifierId, "m1");
  // It reaches a roll through the same door a granted one does...
  assert.equal(R.advantageOn(ch, R.ADVANTAGE_SCOPES.save("str")).length, 1);
  assert.equal(R.advantageOn(ch, R.ADVANTAGE_SCOPES.save("dex")).length, 0);
  // ...and it is NOT a modifier: it carries a real target and no amount, so anything that summed
  // it would quietly count a 0 against that target.
  assert.deepEqual(R.contributions(R.activeModifiers(ch), "save:str"), []);
});

test("an own row with no kind at all is still a modifier — every sheet ever saved", () => {
  // THE REGRESSION THAT MATTERS. `kind` was added by CS-112; not one saved sheet has it, so the
  // default has to be "modifier" or every effect in the campaign would stop counting at once.
  const ch = pc({ ac: 10, modifiers: [{ id: "m1", target: "ac", amount: 2, reason: "Shield of Faith" }] });
  assert.equal(R.armorClass(ch), 12);
  assert.equal(R.modifierTotal(R.activeModifiers(ch), "ac"), 2);
  assert.deepEqual(R.ownAdvantage(ch), []);
});

test("own advantage does not disturb a derived amount", () => {
  // `plainModifiers` feeds every derivation. An advantage row reaching it would read as a 0 on the
  // ability it names and quietly lower what "my Charisma modifier" is worth.
  const ch = pc({ abilities: { cha: 18 }, modifiers: [
    { id: "m1", kind: "advantage", target: "ability:cha", reason: "Rage" },
    { id: "m2", target: "ac", from: "cha", times: 1, reason: "Aura" },
  ] });
  assert.equal(R.deriveValue(ch, "cha"), 4);
  assert.equal(R.modifierAmount(ch, { from: "cha", times: 1 }), 4);
});

test("a bundle's authored lines are cleaned, and junk cannot reach a sheet", () => {
  assert.deepEqual(R.cleanBundleEffect({ kind: "modifier", target: "ac", amount: 2 }),
    { kind: "modifier", target: "ac", amount: 2 });
  assert.deepEqual(R.cleanBundleEffect({ kind: "advantage", target: "save:str" }),
    { kind: "advantage", target: "save:str" });
  assert.deepEqual(R.cleanBundleEffect({ kind: "defence", dtype: "Slashing", standing: "resistant" }),
    { kind: "defence", dtype: "slashing", standing: "resistant" });
  // ⚠️ Vulnerability is ALLOWED here and refused by `cleanBenefit`, and the difference is the point:
  // a seal handing an ally one is nobody's benefit, a player writing one about themselves is a
  // drawback they are choosing to track.
  assert.equal(R.cleanBundleEffect({ kind: "defence", dtype: "fire", standing: "vulnerable" })?.standing,
    "vulnerable");
  // And the refusals.
  assert.equal(R.cleanBundleEffect({ kind: "modifier", target: "vibes", amount: 2 }), null);
  assert.equal(R.cleanBundleEffect({ kind: "advantage", target: "vibes" }), null);
  assert.equal(R.cleanBundleEffect({ kind: "defence", dtype: "sarcasm", standing: "resistant" }), null);
  assert.equal(R.cleanBundleEffect({ kind: "modifier", target: "ac", amount: 0 }), null);
  assert.equal(R.cleanBundleEffect({ kind: "modifier", target: "ac", amount: 99 }), null);
  assert.equal(R.cleanBundleEffect(null), null);
});

test("a bundle needs a name and one line that works", () => {
  assert.equal(R.cleanBundle({ name: "", effects: [{ kind: "modifier", target: "ac", amount: 1 }] }), null);
  assert.equal(R.cleanBundle({ name: "Empty", effects: [] }), null);
  assert.equal(R.cleanBundle({ name: "Junk", effects: [{ kind: "modifier", target: "vibes" }] }), null);
  const ok = R.cleanBundle(RAGE);
  assert.equal(ok.name, "Rage");
  assert.equal(ok.rounds, 10);
  assert.equal(ok.effects.length, 6);
  // A duration off the ladder is not a duration.
  assert.equal(R.cleanBundle({ ...RAGE, rounds: 7 }).rounds, null);
  assert.equal(R.cleanBundles([RAGE, { name: "", effects: [] }]).length, 1);
});

test("one bundle becomes rows in the two stores that already hold them", () => {
  const rows = R.bundleRows(pc(), RAGE, "bnd:x", mk);
  // Modifiers and advantage go to `modifiers`; resistances go to `defences`. Nothing invents a
  // third store, which is what lets the round clock and End combat reach all of it untouched.
  assert.equal(rows.modifiers.length, 3);
  assert.equal(rows.defences.length, 3);
  assert.equal(rows.modifiers.filter(m => m.kind === "advantage").length, 2);
  assert.equal(rows.modifiers.filter(m => m.kind === "modifier").length, 1);
  // Every row of one application shares the group AND the clock — that is what makes "it ended" one
  // fact rather than six that drift apart.
  for (const r of [...rows.modifiers, ...rows.defences]) {
    assert.equal(r.group, "bnd:x");
    assert.equal(r.groupName, "Rage");
    assert.equal(r.rounds, 10);
    assert.equal(r.active, true);
  }
  assert.equal(rows.defences[0].why, "Rage");
  assert.equal(rows.modifiers[0].reason, "Rage");
});

test("a Rage actually moves the numbers, all six lines of it", () => {
  const before = pc({ ac: 10, abilities: { str: 16 } });
  // Nothing before it: this is the state CS-112 found.
  assert.equal(R.modifierTotal(R.activeModifiers(before), "damage"), 0);
  assert.equal(R.defence(before, "slashing"), null);
  assert.equal(R.advantageOn(before, R.ADVANTAGE_SCOPES.save("str")).length, 0);

  const ch = applyBundle(before, RAGE, "bnd:rage");
  assert.equal(R.modifierTotal(R.activeModifiers(ch), "damage"), 3);
  for (const t of ["bludgeoning", "piercing", "slashing"])
    assert.equal(R.defence(ch, t).standing, "resistant");
  assert.equal(R.advantageOn(ch, R.ADVANTAGE_SCOPES.save("str")).length, 1);
  assert.equal(R.advantageOn(ch, R.ADVANTAGE_SCOPES.ability("str")).length, 1);
  // And it halves a hit, which is the whole reason a resistance is worth recording.
  assert.equal(R.mitigate(ch, 20, { type: "slashing" }).dealt, 10);
  // It did not reach anything it does not name.
  assert.equal(R.defence(ch, "fire"), null);
  assert.equal(R.armorClass(ch), 10);
});

test("a bundle is one handle, gathered from the rows themselves", () => {
  const ch = applyBundle(pc(), RAGE, "bnd:rage");
  const live = R.liveBundles(ch);
  assert.equal(live.length, 1);
  assert.equal(live[0].group, "bnd:rage");
  assert.equal(live[0].name, "Rage");
  assert.equal(live[0].count, 6);
  assert.equal(live[0].modifiers.length, 1);
  assert.equal(live[0].advantage.length, 2);
  assert.equal(live[0].defences.length, 3);
  // An effect written by hand belongs to no bundle and must not be swept into one.
  const mixed = { ...ch, modifiers: [...ch.modifiers,
    { id: "solo", target: "ac", amount: 1, reason: "Shield" }] };
  assert.equal(R.liveBundles(mixed).length, 1);
  assert.equal(R.liveBundles(mixed)[0].count, 6);
  // Two applications of the same preset are two bundles, each with its own handle.
  const twice = applyBundle(ch, RAGE, "bnd:second");
  assert.equal(R.liveBundles(twice).length, 2);
});

test("ending a bundle takes back all of it and nothing else", () => {
  const withSolo = applyBundle(
    pc({ modifiers: [{ id: "solo", target: "ac", amount: 1, reason: "Shield of Faith" }],
         defences: [{ id: "d0", type: "fire", standing: "resistant", why: "Ancestry", rounds: null }] }),
    RAGE, "bnd:rage");
  assert.equal(R.liveBundles(withSolo).length, 1);

  const next = R.endBundle(withSolo, "bnd:rage");
  const after = { ...withSolo, modifiers: next.modifiers, defences: next.defences };

  // Gone from every reading.
  assert.equal(R.liveBundles(after).length, 0);
  assert.equal(R.modifierTotal(R.activeModifiers(after), "damage"), 0);
  assert.equal(R.defence(after, "slashing"), null);
  assert.equal(R.advantageOn(after, R.ADVANTAGE_SCOPES.save("str")).length, 0);

  // The two stores are treated differently ON PURPOSE, and this is the assertion that pins it: a
  // modifier is blanked in place so a breakdown can still say what a number was, a defence is
  // removed outright because a stale resistance is one somebody acts on.
  assert.equal(after.modifiers.filter(m => m.group === "bnd:rage").length, 3);
  assert.equal(after.modifiers.filter(m => m.group === "bnd:rage" && m.active !== false).length, 0);
  assert.equal(after.defences.filter(r => r.group === "bnd:rage").length, 0);

  // And what the player wrote by hand is untouched.
  assert.equal(R.armorClass(after), 11);
  assert.equal(R.defence(after, "fire").standing, "resistant");
});

test("a bundle runs out on its own, because its rows are on the sheet's own clock", () => {
  // The free win, and the reason advantage lives in `ch.modifiers` rather than an array of its own:
  // nothing new had to be written to make a ten-round Rage expire.
  const ch = applyBundle(pc(), { ...RAGE, rounds: 1 }, "bnd:rage");
  assert.equal(R.advantageOn(ch, R.ADVANTAGE_SCOPES.save("str")).length, 1);

  const mods = R.tickTimed(ch.modifiers, 1);
  const defs = R.tickTimed(R.ownDefenceRecords(ch), 1);
  const after = { ...ch, modifiers: mods.list,
    defences: defs.list.filter(r => r && r.active !== false) };

  assert.equal(R.advantageOn(after, R.ADVANTAGE_SCOPES.save("str")).length, 0);
  assert.equal(R.modifierTotal(R.activeModifiers(after), "damage"), 0);
  assert.equal(R.defence(after, "slashing"), null);
  assert.equal(R.liveBundles(after).length, 0);
  // The round that ended it can name all six, because every row carried the same clock.
  assert.equal(mods.ended.length + defs.ended.length, 6);
});

// ── A Servant's Challenge Rating (CS-115) ───────────────────────────────
// Transcribed from the vault's Adventurer's CR Table (Grimm Appendix), not invented: when this fails
// the engine is wrong, not the test. Level 11 is CR 15 — what every one of Salomon's Servants says.
test("an adventurer soul's CR is read off its level, exactly as the vault's table states it", () => {
  const table = { 1: 1, 2: 3, 3: 4, 4: 6, 5: 7, 6: 8, 7: 10, 8: 11, 9: 13, 10: 14,
                  11: 15, 12: 17, 13: 18, 14: 20, 15: 21, 16: 22, 17: 23, 18: 25, 19: 27, 20: 28 };
  for (const [level, cr] of Object.entries(table))
    assert.equal(R.adventurerCr(Number(level)), cr, `level ${level}`);
  // Off the table is not a CR — not a 0, and not the nearest row.
  assert.equal(R.adventurerCr(0), null);
  assert.equal(R.adventurerCr(21), null);
  assert.equal(R.adventurerCr(undefined), null);
});

test("the Max Servant CR is the commander's level plus proficiency bonus", () => {
  // The Servant Roster's own number: "Salomon Lev'nali, level 11, PB +4 — Max Servant CR: 15".
  assert.equal(R.maxServantCr(11), 15);
  assert.equal(R.maxServantCr(1), 3);     // 1 + 2
  assert.equal(R.maxServantCr(17), 23);   // 17 + 6
  // And the roster's point: a level-11 soul sits exactly at a level-11 commander's cap.
  assert.equal(R.adventurerCr(11), R.maxServantCr(11));
});

test("a commander can raise a Servant to the last level inside the cap, and no further", () => {
  // CS-116. Salomon at 11 has a cap of CR 15: level 11 is CR 15, level 12 is CR 17 — so 11.
  assert.equal(R.servantLevelCap(11), 11);
  // Level 12 lifts the cap to 16, which still does not reach level 12's 17. A commander's level up
  // does NOT always buy their Servants one — the table's steps are uneven.
  assert.equal(R.servantLevelCap(12), 11);
  assert.equal(R.servantLevelCap(13), 13);   // cap 18, exactly level 13
  assert.equal(R.servantLevelCap(1), 2);     // cap 3, which is level 2's CR
  assert.equal(R.servantLevelCap(20), 18);   // cap 26: level 19 is CR 27
  // Whatever it returns is always inside the cap.
  for (let l = 1; l <= 20; l++)
    assert.ok(R.adventurerCr(R.servantLevelCap(l)) <= R.maxServantCr(l), `commander ${l}`);
});

test("a bundle's resistance never gets written back from an item or a seal", () => {
  // THE CS-104 TRAP, reached through the new door. Applying a bundle rewrites `defences`, and if it
  // built that list from `defenceRecords` it would copy a worn item's resistance onto the character,
  // where it would outlive the armour. `applyBundle` here is exactly what app.js does.
  const withItem = { ...pc(), granted: [{ id: 1, kind: "defence", label: "Ward", player: "Zeke",
    payload: { dtype: "fire", standing: "resistant" }, rounds: 10 }] };
  assert.equal(R.defence(withItem, "fire").standing, "resistant");   // the seal is holding it
  assert.deepEqual(R.ownDefenceRecords(withItem), []);               // and it is not the sheet's

  const after = applyBundle(withItem, RAGE, "bnd:rage");
  // The granted fire resistance was NOT copied onto the sheet by the write.
  assert.equal(after.defences.filter(r => r.type === "fire").length, 0);
  assert.equal(after.defences.length, 3);
});

test("the four kinds keep to themselves when they arrive together", () => {
  const ch = granted([
    { id: 1, kind: "modifier", target: "ac", amount: 2, label: "A" },
    { id: 2, kind: "defence", payload: { dtype: "cold", standing: "immune" }, label: "B" },
    { id: 3, kind: "turn", payload: { turnKind: "bonus", n: 1 }, label: "C" },
    { id: 4, kind: "heal", payload: { dice: "1d4" }, label: "D" },
  ]);
  assert.equal(R.armorClass(ch), 12);
  assert.equal(R.defence(ch, "cold").standing, "immune");
  assert.equal(R.turnAllowance(ch).bonus, 2);
  assert.equal(R.pendingGrants(ch).length, 1);
  // One row each, and no row counted twice anywhere.
  assert.equal(R.grantedEffects(ch).length, 1);
  assert.equal(R.grantedDefences(ch).length, 1);
  assert.equal(R.grantedTurns(ch).length, 1);
});
