// What the sheet looks like. Three zones inside one viewport-height grid: the seven scores and the
// skills on the left, the body on the right, and the rail of campaign tracks down the side.
//
// Nothing here changes state. Every control carries a `data-act` and app.js decides what it means —
// which is also why this file has no inline onclick: it is a module, so a handler written into the
// markup would not be in scope. Event delegation was the better answer anyway.

import * as rules from "./rules.js";
import * as ephemer from "./ephemer.js";
import { state, derived, openUnlocks, pendingLevel } from "./store.js";
import { esc, sign } from "./pop.js";
import { icon, dieIcon } from "./icons.js";

const $ = id => document.getElementById(id);

// The party's plates live in `plates.js` so the DM's board can read them too — this file cannot be
// imported outside a browser, and the server needs the same list to tell the board which painting
// belongs to which plate. Re-exported here because the sheet has always asked view.js for them.
export { PORTRAITS, portraitUrl, fullArtUrl, portraitOf, artUrl } from "./plates.js";

// The effect-target menu lives in `targets.js` for the same reason: the server serves it to the
// Arcanum builder, whose plain <script> files cannot import a module, and the server cannot import
// this one. Re-exported because the sheet has always asked view.js for them.
import { targetLabel, MOD_TARGETS, MOD_AMOUNT_MAX, bundleEffectSays } from "./targets.js";
export { targetLabel, MOD_TARGETS, MOD_AMOUNT_MAX, bundleEffectSays };

// Eight accents, every one of them already a token in the app's palette, so a character can look
// like themselves without any of them looking out of place beside the rest of Ephemer.
export const ACCENTS = [
  { id: "brass", name: "Brass", value: "#B08842" },
  { id: "ember", name: "Ember", value: "#C0553F" },
  { id: "verdant", name: "Verdant", value: "#4E8C6A" },
  { id: "indigo", name: "Indigo", value: "#6274B8" },
  { id: "steel", name: "Steel", value: "#6E8B97" },
  { id: "dream", name: "Dream", value: "#E069A6" },
  { id: "umbral", name: "Umbral", value: "#7A6EA8" },
  { id: "cosmical", name: "Cosmical", value: "#4FA4C4" },
];
export const accentOf = ch => ACCENTS.find(a => a.id === ch?.accent)?.value || "";

// What the AC tile says when you hover it. A base the ARMOUR is setting has to name itself and
// show its working (CS-108), because "why is my AC 17" is unanswerable otherwise — and because
// the number the player typed is still sitting there underneath, losing to it.
function acTitle(ch) {
  const b = rules.baseArmorClass(ch);
  if (!b.from) return `Armour Class — base ${ch.ac || 0}`;
  const s = b.spec || {};
  const parts = [String(s.base)];
  for (const [k, cap] of [["from", s.cap], ["from2", s.cap2]]) {
    if (!s[k]) continue;
    const name = s[k] === "prof" ? "proficiency bonus"
      : `${rules.ABILITY_NAME[s[k]] || s[k]} modifier`;
    parts.push(`${name}${cap != null && cap !== "" ? ` (max +${cap})` : ""}`);
  }
  const typed = Number(ch.ac) || 0;
  return `Armour Class — base ${b.value} from ${b.from}: ${parts.join(" + ")}.`
    + (typed ? ` Your own ${typed} is lower, so the armour's base wins.` : "");
}

// What the Crit tile says. The widened case names the width as well as the number, because at a
// table the two sentences are asked separately: "what do I need" mid-roll, "how much wider am I"
// when the minute is about to run out. `buffTitle` then lists each source under this line.
function critTitle(ch) {
  const n = rules.critRange(ch);
  return n >= 20
    ? "Critical hits on a natural 20 — anything widening the range says so here"
    : `Critical hits on a natural ${n} or more — ${20 - n} wider than a bare 20`;
}

export function renderAll() {
  renderBar();
  if (!state.current) return renderEmpty();
  $("sheet").hidden = false;
  $("noChar").hidden = true;
  // The chosen accent rides on the document so every token that leans on --accent follows it.
  const accent = accentOf(derived());
  document.documentElement.style.setProperty("--accent", accent || "var(--brass)");
  renderLeft();
  renderCentre();
  renderRight();
}

// A portrait where there is one, the character's initials where there is not — never an empty hole.
export function portraitHtml(ch, name, cls = "") {
  const initials = String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2)
    .map(w => w[0].toUpperCase()).join("");
  return ch?.portrait
    ? `<span class="por ${cls}" style="background-image:url('${esc(ch.portrait)}')" role="img" aria-label="${esc(name)}"></span>`
    : `<span class="por ${cls} none" aria-hidden="true">${esc(initials)}</span>`;
}

function renderEmpty() {
  $("sheet").hidden = true;
  $("noChar").hidden = false;
  $("noChar").innerHTML = `<div class="blank">
    <h1>No character yet</h1>
    <p>Make one and it is yours — kept with your account, on every device you sign in from.
      Your DM sets the level, the Dream score and any Fate; everything else is yours.</p>
    <form class="blank-form" data-act="create-form">
      <input class="txt" id="newName" maxlength="60" placeholder="Character name" required autocomplete="off">
      <button class="btn pri" type="submit">Create</button>
    </form>
    <p><button class="btn sm" data-act="char-archived">Archived characters…</button></p></div>`;
}

// ── the bar ─────────────────────────────────────────────────────────────
function renderBar() {
  const c = state.current;
  const saveLabel = { idle: "", saving: "Saving…", saved: "Saved", error: "Not saved", conflict: "Conflict" }[state.save];
  $("barId").innerHTML = !c ? "" : `
    <button class="pick-btn" data-act="pick" title="Switch character">
      ${portraitHtml(c.sheet, c.name, "sm")}
      <b>${esc(c.name)}</b><span>Lv ${c.level}${c.sheet.classes?.length ? ` · ${esc(c.sheet.classes.map(x => x.name).join(" / "))}` : ""}</span>
    </button>`;
  // The level the DM has opened gets the loudest control on the bar and says the number, because it
  // is the one thing on this sheet a player has been waiting for. Everything else they can choose
  // stays behind the quieter count beside it.
  const lvl = pendingLevel();
  const others = openUnlocks().filter(u => u !== lvl).length;
  $("barState").innerHTML = !c ? "" : `
    ${lvl ? `<button class="btn sm lvlup" data-act="level-up" title="Your DM has opened level ${lvl.target_level}">
        ${icon("levelUp")} Level up <em>${lvl.target_level}</em></button>` : ""}
    ${others ? `<button class="btn sm pri" data-act="advance" title="Your DM has opened something for you">
        ${others} to choose</button>` : ""}
    ${(c.unspent?.honor || c.unspent?.morality) ? `<button class="btn sm" data-act="allocate-open">
        ${(c.unspent.honor || 0) + (c.unspent.morality || 0)} to allocate</button>` : ""}
    <button class="btn sm ${state.inInsomnia ? "on" : ""}" data-act="plane"
      title="Where you are standing. Insomnia opens three more attunement slots.">${state.inInsomnia ? "In Insomnia" : "Awake"}</button>
    <span class="savestate ${state.save}" data-act="save-state" tabindex="0"
      title="${esc(state.saveError || "Every change is saved as you make it")}">${esc(saveLabel)}</span>`;
}

// ── flags, and what is changing a number ────────────────────────────────
// A flag you turn on and off is a SQUARE THAT LIGHTS UP, named in its tooltip — the idiom the
// equipment rows already use. A column of tickboxes reads as a form to fill in; a row of lit squares
// reads as a set of states, which is what these are. `attr` is whatever the caller wires it with.
export const toggleHtml = (attr, on, ic, label) =>
  `<button type="button" class="tgl${on ? " on" : ""}" ${attr}
    aria-pressed="${on ? "true" : "false"}" title="${esc(label)}">${icon(ic)}<span class="sr">${esc(label)}</span></button>`;

// Everything adjusting one number, with the lasting ones first — they are the ones that are simply
// true of you, and a list that opens with "3 rounds of Bless" buries them.
export const buffsOn = (ch, target) =>
  rules.contributions(rules.activeModifiers(ch), target)
    .sort((a, b) => Number(b.permanent) - Number(a.permanent));

// The corner mark on a number something is changing: an infinity when every source is lasting, an
// hourglass the moment anything in the mix runs out. The reasons ride on the button's own tooltip,
// so hovering the number answers "why is this 18" without a click.
export function buffMark(list) {
  if (!list.length) return "";
  const timed = list.some(c => !c.permanent);
  return `<span class="bmark ${timed ? "timed" : "lasting"}" aria-hidden="true">${icon(timed ? "timed" : "lasting")}</span>`;
}
export function buffTitle(base, list) {
  if (!list.length) return base;
  return `${base}\n` + list.map(c =>
    `${sign(c.amount)} ${c.reason || "unnamed"}${c.from ? ` (${rules.derivationLabel(c)})` : ""} — ${
      c.permanent ? "lasting" : `${c.rounds} round${c.rounds === 1 ? "" : "s"}`}`).join("\n");
}

// ── left: the seven scores, saves, skills ───────────────────────────────
function renderLeft() {
  const ch = derived();
  const pb = rules.proficiencyBonus(ch.level);
  const q = (state.skillQuery || "").toLowerCase();

  // Anything granted to every ability check, which the CHECK button carries and the score and the
  // save do not — a bonus to checks is not a bonus to the ability.
  const onCheck = rules.abilityCheckContributions(ch);
  // The save's own pip, which is the one proficiency on this sheet that had no control at all:
  // saves were whatever the first class granted, and a Resilient feat, an ancestry or a DM's word
  // could not be written down (Juan, 2026-10-29). Its own button, left of the number, because the
  // number rolls — and a button cannot contain a button.
  const savePip = (c, id, name) => {
    const src = rules.saveProficiencySource(c, id);
    const on = src === "class" || src === "hand";
    const why = { class: `Proficient — from your class. Click to take it away.`,
      hand: `Proficient — set by hand. Click to clear it.`,
      removed: `Your class grants this one and it has been taken away by hand. Click to restore it.`,
      none: `Not proficient in ${name} saves. Click if you are.` }[src];
    return `<button class="ab2-prof ${on ? "on" : ""}${src === "hand" ? " hand" : ""}${
      src === "removed" ? " off" : ""}" data-act="save-prof" data-id="${id}"
      title="${esc(why)}" aria-pressed="${on ? "true" : "false"}"
      aria-label="${esc(`${name} save proficiency`)}">${on ? "●" : src === "removed" ? "◌" : "○"}</button>`;
  };

  const ability = id => {
    const score = rules.abilityScore(ch, id);
    const mod = rules.abilityCheckTotal(ch, id);
    const base = ch.abilities[id];
    const buffed = score !== base;
    const dm = id === "dream";
    const name = rules.ABILITY_NAME[id];
    const prof = rules.saveProficient(ch, id);
    const onScore = buffsOn(ch, `ability:${id}`);
    // This save's own effects AND anything granted to all of them, so the mark on the number and
    // the tooltip under it answer "why is my save +9" whichever way the bonus was written.
    const onSave = rules.saveContributions(ch, id)
      .sort((a, b) => Number(b.permanent) - Number(a.permanent));
    return `<div class="ab2 ${dm ? "dream" : ""}${buffed ? " buffed" : ""}">
      <button class="ab2-roll" data-act="roll-ability" data-id="${id}"
        title="${esc(buffTitle(`Roll a ${name} check`, [...onCheck, ...onScore]))}">
        <i>${esc(name.slice(0, 3))}</i><b>${sign(mod)}</b>${buffMark(onCheck)}</button>
      <button class="ab2-score" data-act="edit-ability" data-id="${id}"
        title="${esc(buffTitle(dm ? `Dream is your DM's to set — base ${base}`
          : `Set the score, or add an effect — base ${base}`, onScore))}"
        ${dm ? "disabled" : ""}>${score}${buffMark(onScore)}</button>
      ${savePip(ch, id, name)}
      <button class="ab2-save ${prof ? "on" : ""}" data-act="roll-save" data-id="${id}"
        title="${esc(buffTitle(`${name} saving throw${prof ? " · proficient" : ""}`,
          [...onSave, ...onScore]))}">${sign(rules.saveTotal(ch, id))}${buffMark(onSave)}</button>
    </div>`;
  };

  // A Servant has six scores, not seven (CS-115). Dream is a player character's seventh ability, set
  // by the DM on the account's own character — so on a soul's sheet it is not zero, it is absent,
  // and the four skills that lean on it (Alter, Fabricate, Incept, Reveal) go with it.
  const servant = isServant();
  const shown = servant ? rules.ABILITIES.filter(id => id !== "dream") : rules.ABILITIES;

  const skills = rules.SKILLS
    .filter(s => !servant || s.abilities[0] !== "dream")
    .filter(s => !q || s.name.toLowerCase().includes(q))
    .map(s => {
      const prof = ch.skills?.[s.id] || 0;
      const multi = s.abilities.length > 1;
      const use = (multi && ch.skillAbility?.[s.id]) || s.abilities[0];
      const dream = s.abilities[0] === "dream";
      // This skill, every skill, every check, and the ability it leans on — the four ways a number
      // in this column can have moved.
      const on = [...rules.skillContributions(ch, s.id), ...buffsOn(ch, `ability:${use}`)];
      return `<div class="sk ${dream ? "dream" : ""}">
        <button class="sk-prof p${prof}" data-act="cycle-prof" data-id="${s.id}"
          title="${prof === 2 ? "Expertise" : prof === 1 ? "Proficient" : "Not proficient"} — click to change"
          aria-label="${esc(s.name)} proficiency">${prof === 2 ? "◉" : prof === 1 ? "●" : "○"}</button>
        <button class="sk-roll" data-act="roll-skill" data-id="${s.id}"
          title="${esc(buffTitle(`Roll ${s.name}`, on))}">
          <span class="sk-nm">${esc(s.name)}</span>
          ${multi ? `<em class="sk-ab" data-act="pick-skill-ability" data-id="${s.id}"
            title="Harvesting uses Wisdom or Intelligence — click to switch">${esc(use.slice(0, 3))}</em>`
            : `<em class="sk-ab mute">${esc(use.slice(0, 3))}</em>`}
          <b>${sign(rules.skillTotal(ch, s.id, use))}${buffMark(on)}</b>
        </button></div>`;
    }).join("");

  $("left").innerHTML = `
    <div class="zone-h"><h2>Scores</h2><span class="pbtag" title="Proficiency bonus">PB ${sign(pb)}</span></div>
    <div class="abs">${shown.map(ability).join("")}</div>
    <div class="legend"><i>mod</i><i>score</i><i></i><i>save</i></div>

    <div class="zone-h"><h2>Skills</h2>
      <input class="txt sm" id="skillQ" placeholder="Find" value="${esc(state.skillQuery || "")}"
        aria-label="Filter skills" data-act="skill-query"></div>
    <div class="sks">${skills || `<p class="hint">Nothing matches.</p>`}</div>

    <div class="zone-h"><h2>Passive</h2></div>
    <div class="passives">
      <span class="pv"><i>Perception</i><b>${rules.passiveScore(ch, "perception")}</b></span>
      <span class="pv"><i>Investigation</i><b>${rules.passiveScore(ch, "investigation")}</b></span>
      <span class="pv"><i>Insight</i><b>${rules.passiveScore(ch, "insight")}</b></span>
    </div>`;
}

// ── centre: the body ────────────────────────────────────────────────────
// Seven, since Ephemer's own systems got their own two. The Dream tab had grown into a drawer
// holding four unrelated things, and the Cognitive Arts are a family in their own right: the
// Cognitions you know, Arcanum Veritas, your Ignitions and the Paragon path all answer to the same
// three Arts. The Grimm is nobody's family but its own.
// Eight now: Minions is its own (CS-113). It sits after Grimms because that is where the half of it
// that is Servants comes from, and before Gear because what answers to you is nearer to you than
// what you are carrying.
const TABS = { combat: "Combat", spells: "Spells", dream: "Dream", arts: "Cognitive Arts",
  grimm: "Grimms", minions: "Minions", gear: "Gear", character: "Character" };
// What the strip prints, where the full name is too long to fit eight of them. The tooltip and the
// aria-label keep the real name, so only the width is abbreviated and never the meaning.
const TAB_SHORT = { arts: "Arts" };
const TAB_ICON = { combat: "attack", spells: "spells", dream: "dream", arts: "cognition",
  grimm: "grimm", minions: "grimm", gear: "gear", character: "character" };
export const TAB_ORDER = Object.keys(TABS);

// ── A Servant's own sheet (CS-115) ──────────────────────────────────────
// Whether the sheet on screen IS a Servant — derived from the soul that points at it, never stored.
// Read from the account's LIST rather than `state.current`, and the reason matters: the list is the
// only response that joins the soul, while `state.current` is replaced by every autosave. Reading it
// from there would flip a Servant back into a player character a second after each edit.
export function isServant(c = state.current) {
  return !!(state.list || []).find(x => x.id === c?.id)?.servantSoul;
}

// The four tabs a Servant does not get, and not because they are empty — because every one of them
// is SOMEBODY ELSE'S DATA. They read the logged-in ACCOUNT, not the character (`ephemer.js` says it
// in its first line: "A Cognition belongs to the ACCOUNT"), so on Catrin's sheet they would draw
// Salomon's Grimm, Salomon's Cognitions and Salomon's own Servants as if they were hers. Dream is
// the fourth: a PC's seventh ability, DM-set on the account's character, with no meaning for a soul.
const SERVANT_HIDDEN_TABS = new Set(["dream", "arts", "grimm", "minions"]);
export function tabOrder() {
  return isServant() ? TAB_ORDER.filter(k => !SERVANT_HIDDEN_TABS.has(k)) : TAB_ORDER;
}

function renderCentre() {
  const ch = derived();
  const max = rules.maxHp(ch);
  const pct = Math.max(0, Math.min(100, Math.round((ch.hp / Math.max(1, max)) * 100)));
  // A Servant's sheet tracks its MAXIMUM and nothing below it (CS-115). Current hit points on the
  // field are the Companion's — Juan's ruling, 2026-12-01, following Gate of Caelum's own line that
  // a Servant "answers the call at zero on anything that accumulates or counts down". A damage
  // button here would be a second HP total for the same creature, which is the exact thing the
  // split exists to prevent. So no bar, no Damage/Heal, and no death saves: a Servant at 0 HP is
  // not dying, it is back in Limbo.
  const servant = isServant();
  const band = servant ? "ok" : ch.hp <= 0 ? "out" : pct <= 25 ? "crit" : pct <= 50 ? "low" : "ok";
  // Temporary hit points get a bar of their own, measured against the same maximum so the two read
  // as one pool — a floor of 4% because 3 temp on a 94 maximum is a bar nobody can see, and the
  // point of a second bar is that you notice it. It can exceed the maximum; the bar simply fills.
  const tempPct = ch.tempHp ? Math.max(4, Math.min(100, Math.round((ch.tempHp / Math.max(1, max)) * 100))) : 0;
  const unhealed = ch.injuries.filter(i => i && !i.healed).length;
  // The tile shows what is LEFT, not the pool: once three dice are spent, printing the whole pool
  // is a lie, and the pool itself is one hover away in the title.
  const hd = rules.hitDiceState(ch);

  // `target` is optional: give one and the tile carries the mark and the breakdown of whatever is
  // changing that number, so hovering AC answers "why is it 12" without opening anything.
  // `target` takes a list as readily as one name, because initiative is moved by two different
  // things — its own effects and anything granted to every ability check, which it is one of.
  const tile = (act, ic, label, value, title, target) => {
    const on = [].concat(target || []).flatMap(t => buffsOn(ch, t));
    return `<button class="tile" data-act="${act}" title="${esc(buffTitle(title, on))}">
      <i>${icon(ic)}${label}</i><b>${value}${buffMark(on)}</b></button>`;
  };

  const c = state.current;
  // Replacing the markup resets the scroll of both scrollers, so where the reader was is carried
  // across the redraw. Without this, preparing a spell halfway down the book throws you back to the
  // top of the tab — and the same was true of every pip and every toggle in every other tab.
  const centre = $("centre");
  // The quick damage field goes the same way as the scroll: a save landing while you are typing
  // redraws this whole column, and a number half typed must not vanish under your hands. Focus
  // travels with it, so the field is still live for the next hit — but only if it was focused
  // HERE, which is why it is read now and not assumed: a dialog opened by the last blow owns the
  // keyboard, and this must not take it back when the save completes.
  const hpq = $("hpQuick");
  const was = {
    centre: centre.scrollTop, panel: document.getElementById("panel")?.scrollTop || 0,
    hp: hpq ? { value: hpq.value, focused: document.activeElement === hpq } : null,
  };
  centre.innerHTML = `
    <div class="vitals">
      <div class="vital ${band}">
        <button class="face-p" data-act="portrait-art"
          title="${ch.portrait ? "See the whole plate" : "Choose a portrait"}"
          aria-label="${ch.portrait ? `See ${esc(c.name)}'s plate whole` : "Choose a portrait"}">
          ${portraitHtml(ch, c.name, "xl")}
          ${ch.portrait ? `<span class="face-z">${icon("seeWhole")}</span>` : ""}
        </button>
        <div class="vital-b">
          <span class="face-n">
            <b>${esc(c.name)}</b>
            <em>Lv ${c.level}${ch.ancestry ? ` · ${esc(ch.ancestry)}` : ""}${ch.classes?.length ? ` · ${esc(ch.classes.map(x => x.name).join(" / "))}` : ""}</em>
          </span>
          <div class="hp-top">
            ${servant
              ? `<button class="hp-n" data-act="hp" title="Maximum hit points — the Companion tracks what is left on the field">
                  ${icon("hp", "hp-ic")}<em>max</em> ${max}</button>`
              : ch.hp > 0
              ? `<button class="hp-n" data-act="hp" title="Temporary hit points, a critical hit, and the maximum">
                  ${icon("hp", "hp-ic")}${ch.hp}<em>/${max}</em>${ch.tempHp ? `<u>+${ch.tempHp}</u>` : ""}
                </button>`
              : deathSaves(ch, unhealed)}
            <button class="hp-more" data-act="hp" title="Temporary hit points, a critical hit, and the maximum"
              aria-label="More hit point controls">${icon("more")}</button>
          </div>
          ${servant ? `<p class="hint">Hit points <b>on the field</b> are the
            <a href="../grimms/">Companion</a>'s — this sheet holds the maximum it summons at.</p>` : `
          <span class="hp-bars">
            <span class="hp-bar" title="${ch.hp} of ${max} hit points"><i style="width:${pct}%"></i></span>
            ${ch.tempHp ? `<span class="hp-bar temp" title="${ch.tempHp} temporary hit point${ch.tempHp === 1 ? "" : "s"} — spent before your own">
              <i style="width:${tempPct}%"></i></span>` : ""}
          </span>
          <div class="hp-do">
            <button class="hp-go dmg" data-act="hp-quick" data-id="dmg" title="Take that much damage">
              ${icon("damage")}<span>Damage</span></button>
            <input class="txt hp-in" id="hpQuick" type="number" min="0" max="999" inputmode="numeric"
              placeholder="0" aria-label="How many hit points" autocomplete="off">
            <button class="hp-go heal" data-act="hp-quick" data-id="heal" title="Heal that much">
              ${icon("heal")}<span>Heal</span></button>
          </div>
          ${incomingChip(ch)}`}
        </div>
        <button class="face-edit" data-act="portrait" title="Change portrait" aria-label="Change portrait">${icon("pickPlate")}</button>
      </div>
      <div class="tiles">
        ${tile("edit-ac", "ac", "AC", rules.armorClass(ch), acTitle(ch), "ac")}
        ${tile("roll-init", "initiative", "Init", sign(rules.initiative(ch)),
          "Roll initiative — a Dexterity check, so a bonus to ability checks counts",
          ["initiative", rules.CHECK_ALL])}
        ${tile("edit-speed", "speed", "Speed", rules.speed(ch), `Speed in feet — base ${ch.speed}`, "speed")}
        ${servant ? "" : tile("verum", "saveDC", "Verum DC", rules.verumDC(ch),
          `8 + proficiency ${sign(rules.proficiencyBonus(ch.level))} + highest non-Dream modifier ${sign(rules.verumModifier(ch))} + Dream ${sign(rules.abilityModifier(ch, "dream"))}`,
          "saveDc")}
        ${tile("crit", "crit", "Crit", rules.critRangeSays(ch), critTitle(ch), "crit")}
        ${tile("hit-dice", "hitDice", "Hit dice", esc(hitDiceLeft(ch) || "—"),
          hd.used ? `${hd.left} of ${hd.total} left — your pool is ${hd.pool}`
            : "Spend a hit die on a short rest, or with a Quick Action")}
        ${servant ? "" : tile("death-saves", "deathDC", "Death DC", rules.deathSaveDC(ch.wounds, unhealed),
          `Death save DC — 10 + ${ch.wounds} Wounds + ${unhealed} unhealed Injuries`)}
        ${tile("conc", "concentration", "Conc", rules.concentrationDC(0, ch.wounds, unhealed) + "+",
          "Concentration DC floor — rises with half the damage taken")}
      </div>
    </div>

    ${conditionBar(ch)}
    ${defenceBar(ch)}

    <div class="tabs">${tabOrder().map(k => [k, TABS[k]]).map(([k, label]) =>
      `<button class="tab ${state.view === k ? "on" : ""}" data-act="tab" data-id="${k}"
        title="${label}" aria-label="${label}">
        ${icon(TAB_ICON[k])}<span class="tab-n">${TAB_SHORT[k] || label}</span></button>`).join("")}
      <span class="sp"></span>
      <button class="btn sm" data-act="compendium" data-id="spell" title="Races, classes, feats, spells and items">${icon("compendium")} Compendium</button>
      <button class="btn sm" data-act="dice" title="Roll any expression">${icon("dice")} Dice</button>
    </div>
    <div class="panel" id="panel">${panelHtml(ch)}</div>`;

  centre.scrollTop = was.centre;
  const panel = document.getElementById("panel");
  if (panel) panel.scrollTop = was.panel;
  if (was.hp) {
    const field = $("hpQuick");
    if (field) { field.value = was.hp.value; if (was.hp.focused) field.focus(); }
  }
}

const hitDiceLeft = ch =>
  rules.formatHitDice(rules.hitDiceState(ch).rows.map(r => ({ die: r.die, n: r.left })));

// At zero hit points the number is the one thing on this panel that says nothing: it is always 0,
// and what the table actually needs to see is how close this character is to dying (Juan,
// 2026-10-28). So the number's place is taken by the death saves themselves — three for, three
// against, each one a click — with the DC beside them, which is the campaign's own number: 10 plus
// a Wound and an unhealed Injury apiece.
//
// Nothing here CLEARS the marks when hit points come back. Whether regaining a hit point resets
// death saves in Ephemer is the DM's ruling, not this sheet's to make, and the same marks are a
// click away in the Death DC tile with its Clear. Logged as an open question.
function deathSaves(ch, unhealed) {
  const ok = Math.max(0, Math.min(3, ch.deathSaveSuccesses || 0));
  const no = Math.max(0, Math.min(3, ch.deathSaveFailures || 0));
  const dc = rules.deathSaveDC(ch.wounds, unhealed);
  // Three of either ends it, and the panel should say so in a word rather than leave the reader
  // counting pips. Until then the label is the DC, because that is what is about to be rolled.
  // The label is kept SHORT on purpose: six pips and two marks already fill this line, and the
  // panel is often under 200px wide. A skull and the DC say everything "Death saves · DC 10" did.
  const state = no >= 3 ? { cls: "dead", text: "Dead" }
    : ok >= 3 ? { cls: "stable", text: "Stable" }
    : { cls: "", text: `${icon("deathDC")}DC ${dc}` };
  const pips = (key, n, kind) => [1, 2, 3].map(i =>
    `<button class="dpip ${kind}${i <= n ? " on" : ""}" data-act="ds-set" data-k="${key}" data-i="${i}"
      aria-label="${kind === "ok" ? "Success" : "Failure"} ${i} of 3"></button>`).join("");
  return `<div class="dsave ${state.cls}">
    <button class="dsave-k" data-act="death-saves"
      title="Death saves — DC ${dc}: 10 + ${ch.wounds} Wound${ch.wounds === 1 ? "" : "s"} + ${unhealed} unhealed Injur${unhealed === 1 ? "y" : "ies"}. Roll or clear them here.">${state.text}</button>
    <span class="dsave-g" title="Successes — ${ok} of 3">${icon("dsOk")}${pips("deathSaveSuccesses", ok, "ok")}</span>
    <span class="dsave-g" title="Failures — ${no} of 3">${icon("dsNo")}${pips("deathSaveFailures", no, "no")}</span>
  </div>`;
}

// ── what is hitting you ─────────────────────────────────────────────────
// The damage field knows how much; this says what KIND, and it is the whole reason the defences can
// be applied rather than remembered. It appears only for a character who has a defence recorded:
// for everyone else the type of an incoming hit changes no number on this sheet, and a control that
// never does anything is a control in the way.
//
// It is session state, not the character's — `state.dmgType` — because what is hitting you is not a
// fact about you, and the next blow is as likely to be something else. It does stick between hits,
// since a dragon tends to breathe twice.
function incomingChip(ch) {
  if (!rules.defenceList(ch).length) return "";
  const type = state.dmgType || "";
  const abs = !!state.dmgAbsolute;
  const d = type ? rules.defence(ch, type) : null;
  const t = type ? rules.DAMAGE_BY_ID[type] : null;
  const red = d ? rules.absoluteReduction(ch, d.standing) : 0;
  // What it will do, in the fewest words that are still true — read before the hit, not after.
  const says = !t ? "" : !d ? "nothing of yours applies"
    : d.cancelled ? "cancelled out"
    : t.irresistible ? "irresistible"
    : d.standing === "vulnerable" ? "doubled"
    : abs ? `−${red}`
    : d.standing === "immune" ? "no damage" : "halved";
  return `<div class="incoming">
    <span class="incoming-k">Incoming</span>
    <button class="chip ${type ? "on" : ""} ${d ? d.standing : ""}" data-act="dmg-type"
      title="What kind of damage is coming in. Anything typed here meets your defences before it lands — and a seal from Rank IV arrives Absolute, which is the toggle inside.">
      ${icon("defence")}${type ? esc(rules.damageTypeName(type, abs)) : "Untyped"}${says ? ` · ${esc(says)}` : ""}</button>
    ${type ? `<button class="x" data-act="dmg-untype" title="Back to untyped" aria-label="Back to untyped">×</button>` : ""}
  </div>`;
}

// ── the defences, and what you can see with ─────────────────────────────
// Each chip says the same thing twice on purpose: what the ordinary type costs you, and what the
// Absolute form costs you. Those two answers are different numbers under this campaign's ruleset
// and the table needs both — at level 17 a printed immunity stops being a wall and becomes a toll.
// One defence, as a chip. Written once and used in the bar, because a defence that read one way
// above the tabs and another way inside them would be two answers to one question.
function defenceChips(ch) {
  return rules.defenceList(ch).map(r => {
    const st = rules.STANDING_BY_ID[r.standing];
    const red = rules.absoluteReduction(ch, r.standing);
    // A defence against something irresistible is kept and shown as doing nothing, rather than
    // refused when it is typed in: it is still true of the character, and the sheet saying so is
    // more use at a table than the sheet arguing about it.
    const dead = !!r.irresistible && r.standing !== "vulnerable";
    // A record that is cancelled by another one on the same type reads as struck through too: it
    // is true of the character and worth nothing this moment, which is the same thing to say.
    const net = rules.defence(ch, r.type);
    const moot = !dead && net.cancelled;
    // NOTATION, not prose (Juan, 2026-10-29: four of them took too much room). "halved · Infernal
    // −4" is 150px of a bar that has to hold five; `½ · −4` is 80 and says the same two things —
    // what the ordinary form costs you, and what the Absolute one does. The words are all still
    // there on the tooltip, which is where a number that needs explaining belongs.
    //
    // The standing's own glyph went with them: the symbol IS the standing now, so ½, 0 and ×2 tell
    // the three apart without the colour and without an icon ahead of the name.
    const says = dead ? "—"
      : r.standing === "vulnerable" ? "×2"
      : `${r.standing === "immune" ? "0" : "½"} · −${red}`;
    // What a screen reader gets, since the chip's own text is now symbols.
    const spoken = dead ? `${r.name} — ${st.name}, no effect`
      : r.standing === "vulnerable" ? `${r.name} — vulnerable, doubled`
      : `${r.name} — ${st.name}, ${st.ordinary}, ${red} off Absolute damage`;
    const title = [
      `${r.name} → ${r.absolute}${r.born ? " (born Absolute)" : ""} — ${st.name}`,
      r.rounds == null ? "Lasting — it is simply true of you."
        : `${r.rounds} round${r.rounds === 1 ? "" : "s"} left, counting down when you confirm a round.`,
      dead ? `${r.name} is irresistible. Nothing resists, reduces or absorbs it, so this never applies.`
        : `Ordinary ${r.name.toLowerCase()}: ${st.ordinary}.`,
      dead || r.standing === "vulnerable" ? "" : `${r.absolute}: ${red} off the roll, never below 0.`,
      moot ? `Cancelled while your other ${r.name.toLowerCase()} record stands — a resistance and a vulnerability cancel.` : "",
      // A defence the GEAR is granting says so, and says the one thing that matters about it: it
      // is not yours to edit, and it leaves when the item does. That is the whole point of CS-104
      // — a typed-in resistance is the thing people forget to remove.
      r.source === "item" ? `From ${r.why} — it arrives and leaves with the item, so it is not edited here.`
        : r.source === "granted" ? `From ${r.why} — another player's seal is holding it over you. Click to drop it.`
        : r.why ? `Source: ${r.why}` : "No source recorded — click to add one.",
      r.note || "",
    ].filter(Boolean).join("\n");
    const worn = r.source === "item";
    const given = r.source === "granted";
    // A granted defence is not on this sheet, so the chip asks the server to end the row rather
    // than cutting something out of the player's own list — the same door the modifier rows use.
    const act = worn ? `data-act="def-item" data-id="${esc(r.where || "")}"`
      : given ? `data-act="effect-end" data-id="${esc(r.grantedId)}"`
      : `data-act="def-open" data-id="${esc(r.id)}"`;
    return `<button class="dfn ${r.standing}${dead || moot ? " dead" : ""}${worn ? " worn" : ""}${given ? " granted" : ""}"
      ${act}
      title="${esc(title)}" aria-label="${esc(spoken)}${worn || given ? `, from ${r.why}` : ""}">
      <b>${esc(r.name)}</b><em aria-hidden="true">${esc(says)}</em>
      ${r.rounds == null ? "" : `<span class="dfn-r">${icon("timed")}${r.rounds}r</span>`}</button>`;
  }).join("");
}

// Defences ride beside the conditions, above the tabs (Juan, 2026-10-29) — and for the same reason
// conditions do: **what the world's harm is worth against you is read as often as what you are
// suffering from**, and neither should disappear the moment somebody opens their spells. It is the
// bar's own idiom throughout: one line, chips that scroll sideways rather than wrapping the layout
// taller, and an Add at the end.
//
// A type whose records cancel gets one chip of its own at the end rather than a line under them —
// the bar has no room for a paragraph, and "why did that not halve" still has to be answerable
// without opening anything.
function defenceBar(ch) {
  const chips = defenceChips(ch);
  const cancelled = rules.defenceTypes(ch).filter(t => t.cancelled);
  const net = cancelled.map(t => `<button class="chip warn" data-act="def-open" data-id="${esc(
    (rules.defenceList(ch).find(r => r.type === t.id) || {}).id || "")}"
    title="${esc(`${t.name}: a resistance and a vulnerability on one type cancel, so ${
      t.name.toLowerCase()} damage lands whole.`)}">${icon("vulnerable")}${esc(t.name)} cancels</button>`).join("");

  return `<div class="condbar dfnbar${chips ? " live" : ""}">
    <span class="condbar-k" title="What the world's harm is worth against you. Typed damage is mitigated as it lands — pick the kind beside the damage field.">
      ${icon("defence")}Defences</span>
    <div class="chips">
      ${chips || `<span class="hint">Nothing recorded — damage lands whole</span>`}
      ${net}
    </div>
    <button class="btn sm" data-act="def-add" title="Resistance, immunity or vulnerability to a damage type — lasting, or for a few rounds">Add</button>
  </div>`;
}

// What is left of CS-032 once the defences moved up to their own bar. Senses are read far less
// often than a resistance is and never change mid-fight, so they stay inside the tab — one row,
// with Ephemer's own sense derived rather than recorded.
function sensesCard(ch) {
  const senses = rules.senseList(ch).map((s, i) =>
    `<button class="chip on" data-act="sense-open" data-id="${i}"
      title="${esc(s.why ? `${s.name} — ${s.why}` : `${s.name} — click to change or remove`)}">
      ${esc(s.name)}${s.range ? ` ${s.range} ft` : ""}</button>`).join("");

  return `<section class="card">
    <h3>${icon("senses")} Senses <span class="r">
      <button class="btn sm" data-act="sense-add" title="Darkvision, Blindsight, Truesight…">Add</button></span></h3>
    <div class="chips">${senses || `<span class="hint">Sight only.</span>`}
      ${isServant() ? "" /* Derived from Dream, which a Servant does not have (CS-115) */ : `<button class="chip" data-act="cog-sense"
        title="Ephemer's own sense, derived rather than recorded: Dream 18 or better grants a second use.">
        Cognitive Sense ×${rules.cognitiveSenseUses(ch)}</button>`}</div>
    ${rules.defenceList(ch).length ? `<p class="hint">Your <b>defences</b> are in the bar above the
      tabs, where they stay whichever tab you are on. From Rank IV a seal arrives <b>Absolute</b>:
      resistance stops halving and starts subtracting ${rules.absoluteReduction(ch, "resistant")},
      immunity ${rules.absoluteReduction(ch, "immune")}.</p>` : ""}
  </section>`;
}

// ── Inspiration ─────────────────────────────────────────────────────────
// Six dice, each its own button: press one to take a die of that kind or to spend one you hold.
// The count rides on the die itself, and an hourglass appears the moment any of them is on a clock,
// because a d6 that expires in two rounds and a d6 that waits forever are not the same die — the
// same distinction the buffed numbers make everywhere else on this sheet.
function inspirationCard(ch) {
  const held = rules.inspirationHeld(ch);
  const dice = rules.INSPIRATION_DICE.map(die => {
    const mine = rules.inspirationOf(ch, die);
    const timed = mine.filter(d => d.rounds != null);
    const title = mine.length
      ? `${mine.length} ${die}${mine.length === 1 ? "" : "s"} — ${mine.map(d =>
          `${d.why || "unnamed"}${d.rounds == null ? " (until used)" : ` (${d.rounds}r)`}`).join(", ")}`
      : `No ${die}. Click to take one.`;
    return `<button class="insp ${mine.length ? "have" : ""}" data-act="insp" data-id="${die}"
      title="${esc(title)}" aria-label="${die}${mine.length ? `, ${mine.length} held` : ""}">
      ${dieIcon(die)}
      ${mine.length ? `<u>${mine.length}</u>` : ""}
      ${timed.length ? `<span class="bmark timed" aria-hidden="true">${icon("timed")}</span>` : ""}
    </button>`;
  }).join("");

  return `<section class="card insp-card">
    <h3>${icon("inspiration")} Inspiration ${held.length ? `<span class="r"><b class="fate-n">${held.length}</b></span>` : ""}</h3>
    <div class="insps">${dice}</div>
    ${held.length ? `<div class="chips">` + held.map(d => `
      <button class="chip on" data-act="insp-open" data-id="${esc(d.id)}"
        title="${esc(`${d.die}${d.why ? ` — ${d.why}` : ""} · ${d.rounds == null ? "until used" : `${d.rounds} round${d.rounds === 1 ? "" : "s"} left`}`)}">
        ${esc(d.die)}${d.why ? ` ${esc(d.why)}` : ""}${d.rounds == null ? "" : ` · ${d.rounds}r`}</button>`).join("") + `</div>`
      : `<p class="hint">A die someone handed you — Bless, a Bard's note, a DM's nod. Press one to
         take it <b>until used</b> or for a few rounds, and press it again to spend it.</p>`}
  </section>`;
}

// Conditions belong with the vitals rather than inside the Combat tab: what you are suffering from
// is read as often as your AC, and it should not disappear the moment you open your spells.
// Concentration rides the same line, because dropping it is the other thing people forget.
function conditionBar(ch) {
  const chips = (ch.conditions || []).map((x, i) => {
    const name = typeof x === "string" ? x : x.name;
    const known = rules.CONDITIONS[typeof x === "string" ? "" : x.id];
    return `<button class="chip on" data-act="cond-del" data-id="${i}"
      title="${esc(known ? known.note : "Click to remove")}">${esc(name)} ×</button>`;
  }).join("");

  return `<div class="condbar${chips || ch.concentrating ? " live" : ""}">
    <span class="condbar-k" title="The campaign rewrites Stunned and Paralyzed — add those from the list, not from memory">
      ${icon("condition")}Conditions</span>
    <div class="chips">
      ${chips || `<span class="hint">None</span>`}
      ${ch.concentrating ? `<button class="chip conc" data-act="conc-drop"
        title="Click to drop concentration">${icon("concentration")}${esc(ch.concentrating)} ×</button>` : ""}
    </div>
    <button class="btn sm" data-act="cond-add" title="Add a condition">Add</button>
  </div>`;
}

function panelHtml(ch) {
  // A Servant has no Dream, Arts, Grimms or Minions tab. If the view was left on one of them —
  // switching from Salomon's sheet to Catrin's keeps `state.view` — fall to Combat rather than
  // drawing the commander's account data on the Servant's sheet for one frame.
  if (isServant() && SERVANT_HIDDEN_TABS.has(state.view)) return combatPanel(ch);
  if (state.view === "combat") return combatPanel(ch);
  if (state.view === "spells") return spellPanel(ch);
  if (state.view === "dream") return dreamPanel(ch);
  if (state.view === "arts") return artsPanel(ch);
  if (state.view === "grimm") return grimmPanel(ch);
  if (state.view === "minions") return minionPanel(ch);
  if (state.view === "gear") return gearPanel(ch);
  return characterPanel(ch);
}

function combatPanel(ch) {
  // Resolved to the character's level first (CS-087), so the row shows the die this character is
  // actually holding rather than the one the weapon started with.
  const critOn = rules.critRange(ch);
  const attacks = ch.attacks.length ? rules.attackList(ch).map((a, i) => {
    // Worked out rather than read off the row (CS-021): the ability, the proficiency, the
    // weapon's enhancement and whatever is lifting every attack right now. The tooltip carries
    // every term by name, because a number a player cannot take apart is a number they have to
    // trust, and nobody trusts a character sheet.
    const hit = rules.attackBonus(ch, a);
    const groups = rules.damageGroups(ch, a);
    const why = hit.parts.filter(p => p.amount)
      .map(p => `${p.reason} ${sign(p.amount)}`).join(" · ");
    // An attack whose weapon is in the pack, unattuned, or gone. It still rolls — the sheet
    // referees nothing — but it says so, and its enhancement is already out of the number above.
    const link = rules.attackItem(ch, a);
    const stowed = link && !link.active;
    // What rolls every time, and what waits to be asked for. A conditional rider is NOT in
    // `groups` until it is armed at the roll, so it is counted separately or the row would say
    // nothing about dice the weapon plainly has.
    const riders = groups.slice(1);
    const waiting = rules.conditionalRiders(a);
    return `
    <div class="atk${stowed ? " stowed" : ""}">
      <button class="atk-nm" data-act="atk-roll" data-id="${i}" title="${esc(
        `Roll to hit — ${why || "nothing is adding to this"}${
          critOn < 20 ? `. Critical on ${critOn} or more` : ""}${
          stowed ? `. ${link.missing ? `${link.name} is not on this character` : `${link.name} is not in a slot`}` : ""}`)}">
        <b>${esc(a.name || "Attack")}</b><span>${sign(hit.total)} to hit${
          stowed ? " · stowed" : ""}${hit.legacy ? " · typed" : ""}</span></button>
      <button class="atk-dmg" data-act="atk-dmg" data-id="${i}"
        title="${esc([
          `Roll damage — ${rules.damageSays(ch, a) || "nothing to roll"}.`,
          groups[0]?.why.length ? groups[0].why.map(w => `${w.reason} ${sign(w.amount)}`).join(" · ") : "",
          waiting.length ? `Offered at the roll: ${waiting.map(r =>
            `${r.dice} ${r.type || "damage"} when ${r.when}`).join("; ")}.` : "",
          a.nextStep ? `The dice become ${a.nextStep.damage || "more"} at level ${a.nextStep.at}.`
            : a.stepAt ? `This is the step that began at level ${a.stepAt}.` : "",
        ].filter(Boolean).join(" "))}">
        ${esc(rules.groupExpr(groups[0] || { flat: 0 }))}${
          groups[0]?.type ? ` <em>${esc(groups[0].type)}</em>` : ""}${
          riders.length ? `<i class="atk-plus" title="${esc(riders.map(g =>
            `${rules.groupExpr(g)} ${g.type || "damage"}${g.label ? ` — ${g.label}` : ""}`).join(" · "))}">+${riders.length}</i>` : ""}${
          // A question mark, not a count: these are dice the weapon has and this swing may not.
          waiting.length ? `<i class="atk-when" title="${esc(waiting.map(r =>
            `${r.dice} ${r.type || "damage"}${r.label ? ` — ${r.label}` : ""}, when ${r.when}`).join(" · "))}">?</i>` : ""}${
          a.nextStep ? `<i class="atk-step" title="Grows at level ${a.nextStep.at}">▴</i>` : ""}</button>
      ${a.versatile ? `<button class="atk-alt" data-act="atk-alt" data-id="${i}"
        title="${esc(`${a.versatileName || "Two-handed"} — ${rules.damageSays(ch, a, { versatile: true })}`)}">${
        esc((a.versatileName || "Two-handed").slice(0, 2).toLowerCase())}</button>` : ""}
      <button class="atk-crit" data-act="atk-crit" data-id="${i}"
        title="Critical — doubles every damage die, including the riders, and never a modifier${
          critOn < 20 ? `. This character crits on ${critOn} or more.` : ""}">${
        critOn < 20 ? `crit ${critOn}+` : "crit"}</button>
      <button class="atk-ed" data-act="atk-edit" data-id="${i}"
        title="What this attack is made of" aria-label="Edit ${esc(a.name || "attack")}">${icon("more")}</button>
      <button class="x" data-act="atk-del" data-id="${i}" aria-label="Remove ${esc(a.name || "attack")}">×</button>
    </div>`;
  }).join("") : `<p class="hint">No attacks yet. Add the ones you actually use — they roll from here.</p>`;

  // The turn's allowance, which is no longer always one of each: Haste grants an Action, a Grimm
  // may grant a second Reaction, and a grant can be permanent or run for a few rounds. Each slot is
  // its own pip, so "I have two Actions and have spent one" is a thing the tracker can say.
  const allow = rules.turnAllowance(ch);
  // Yours and anything a seal is holding over you, in the order the allowance counted them, so the
  // pip a player clicks is the grant the × beside it gives back.
  const grantsFor = k => rules.allTurnGrants(ch).filter(g => g && g.active !== false && g.kind === k);
  const econ = Object.keys(allow).filter(k => allow[k] > 0).map(k => {
    const used = rules.turnUsed(ch, k);
    const gs = grantsFor(k);
    const pips = Array.from({ length: allow[k] }, (_, i) => {
      const extra = i >= (rules.TURN_BASE[k] || 0);
      const g = extra ? gs[i - (rules.TURN_BASE[k] || 0)] : null;
      return `<button class="epip ${i < used ? "spent" : ""}${extra ? " extra" : ""}"
        data-act="econ" data-id="${k}" data-i="${i}"
        title="${esc(g ? `${ACTION_COST[k] || k} — ${g.why || "granted"}${g.rounds == null ? "" : ` · ${g.rounds}r`}`
          : `${ACTION_COST[k] || k} — click to spend`)}"
        aria-label="${esc(ACTION_COST[k] || k)} ${i + 1} of ${allow[k]}"></button>`;
    }).join("");
    return `<div class="econ ${used >= allow[k] ? "done" : ""}">
      <span class="econ-n">${esc(ACTION_COST[k] || k)}</span>
      <span class="epips">${pips}</span>
      ${gs.length ? (() => {
        const last = gs[gs.length - 1];
        // A granted one is not on this sheet, so giving it back is a word with the server.
        const act = last.source === "granted"
          ? `data-act="effect-end" data-id="${esc(last.grantedId)}"`
          : `data-act="grant-del" data-id="${esc(last.id)}"`;
        return `<button class="x" ${act}
          title="Give back ${esc(last.why || "the extra")}" aria-label="Remove the extra">×</button>`;
      })() : ""}
    </div>`;
  }).join("");

  const timedGrants = rules.allTurnGrants(ch).filter(g => g && g.active !== false && g.rounds != null);

  // Things this character can DO, as opposed to things they can hit with. Some are permanent — a
  // class feature, a Quick Action they always have — and some last a few rounds, because a spell or
  // a Grimm ability granted them for a minute. The timed ones count down on the same confirmed
  // round the modifiers do, so one button moves the whole sheet forward.
  const live = (ch.actions || []).filter(a => a && a.active !== false);
  // ⚠️ The empty line has to know about the gear below it. "Nothing here yet" printed above six
  // rows of an item's own doings is the card arguing with itself.
  const gear = rules.itemActions(ch).length;
  const actions = live.length ? live.map(a => `
    <div class="act2 ${a.cost || ""}">
      <button class="act2-b" data-act="action-open" data-id="${esc(a.id)}" title="${esc(a.text || a.name)}">
        <span class="act2-n">${esc(a.name)}</span>
        ${a.cost ? `<span class="tag">${esc(ACTION_COST[a.cost] || a.cost)}</span>` : ""}
        ${a.rounds == null ? "" : `<span class="tag k">${a.rounds}r</span>`}
      </button>
      <button class="x" data-act="action-del" data-id="${esc(a.id)}" aria-label="Remove ${esc(a.name)}">×</button>
    </div>`).join("")
    : gear
      ? `<p class="hint">Nothing you have added yourself. Your gear's own doings are below —
         <b>Add</b> is for a Quick Action, a Grimm ability, something a spell granted you.</p>`
      : `<p class="hint">Nothing here yet. Add the things you can <em>do</em> — a Quick Action, a
         Grimm ability, something a spell granted you for a minute.</p>`;

  // This turn comes first: it is the thing you look at on every one of your turns, and the thing
  // you reach for before you have decided which attack to make.
  return `<section class="card">
      <h3>${icon("round")} This turn <span class="r">
        <button class="btn sm" data-act="grant-add" title="Haste, a second Reaction, a Quick Action someone handed you">+ Extra</button>
        <button class="btn sm" data-act="new-turn" title="Hand the action economy back">New turn</button></span></h3>
      <div class="econs">${econ}</div>
      <p class="hint">A tracker, not a referee — rolling an attack does not spend anything.
        ${timedGrants.length ? `Extras run out when you confirm a round.` : ""}</p>
    </section>

    <section class="card">
      <h3>${icon("attack")} Attacks <span class="r"><button class="btn sm" data-act="atk-add">Add</button></span></h3>
      <div class="atks">${attacks}</div>
    </section>

    ${sensesCard(ch)}

    <section class="card">
      <h3>${icon("action")} Actions <span class="r">
        <button class="btn sm" data-act="action-add">Add</button></span></h3>
      <div class="acts2">${actions}</div>
      ${live.some(a => a.rounds != null) ? `<p class="hint">Timed ones run out when you confirm a round.</p>` : ""}
      ${gearActions(ch)}
    </section>`;
}

// What your GEAR lets you do, on the tab where you do it. An imported item's features all land
// under "Items" on the Character tab — right for "what does this thing do", wrong for "it is my
// turn" — so the ones you act with are repeated here, with the charges you spend them from.
//
// 🔑 NOTHING IS COPIED ONTO THE CHARACTER. `rules.itemActions` reads `ch.features` at draw time and
// each row carries that feature's own index, so the pips below fire the SAME `feat-use` the
// Character tab's do: spend one here and it is spent there, because they are one pool drawn twice.
// A second copy on the sheet would have been two pools and one of them always wrong.
function gearActions(ch) {
  const list = rules.itemActions(ch);
  if (!list.length) return "";
  return `<div class="gearacts">
    <div class="zone-h sm"><h4>${icon("needsAttunement")} From your gear</h4></div>
    ${list.map(f => `
      <div class="act2 ${f.cost || ""}">
        <button class="act2-b" data-act="gear-open" data-id="${f.i}" title="${esc(f.text || f.name)}">
          <span class="act2-n">${esc(f.name)}</span>
          ${f.cost ? `<span class="tag">${esc(ACTION_COST[f.cost] || f.cost)}</span>` : ""}
          ${f.dc ? `<span class="tag dc" title="This feature's own save DC — the item's number, not yours.">DC ${f.dc}</span>` : ""}
        </button>
        ${featurePips(ch, f)}
      </div>`).join("")}
  </div>`;
}

function spellPanel(ch) {
  const slots = ch.spells?.slots || {};
  const slotsShort = String(ch.spells?.slotsReset || "l").toLowerCase() === "s";
  const rows = Array.from({ length: 9 }, (_, i) => i + 1).filter(l => slots[l]?.max).map(l => {
    const { max = 0, used = 0 } = slots[l];
    let pips = "";
    for (let i = 0; i < max; i++)
      pips += `<button class="pip ${i < used ? "used" : ""}" data-act="slot" data-id="${l}" data-i="${i}"
        aria-label="Level ${l} slot ${i + 1}"></button>`;
    return `<div class="slotrow"><i>${l}</i><div class="pips">${pips}</div>
      <span class="hint">${max - used}/${max}</span></div>`;
  }).join("");

  // One spell attack and one save DC per casting class, because the ability differs per class and a
  // published spell is never resisted at the Verum DC. Null means the catalogue has not answered yet.
  const casting = state.classPlan ? rules.spellcasting(ch, state.classPlan) : [];
  const castStats = casting.map(c => `
    <div class="stat"><b>${c.dc}</b><i>${esc(c.className)} save DC</i></div>
    <div class="stat"><b>${sign(c.attack)}</b><i>${esc(c.className)} attack</i></div>`).join("");

  return `<section class="card">
      <h3>Spellcasting</h3>
      ${casting.length ? `<div class="stats">${castStats}</div>
        <p class="hint">${casting.map(c => `<b>${esc(c.className)}</b> casts with ${esc(c.abilityName)}
          (${sign(c.mod)}) — DC 8 + proficiency ${sign(rules.proficiencyBonus(ch.level))} + ${sign(c.mod)}`).join("; ")}.
          ${casting.length > 1 ? "Each class keeps its own ability, and your proficiency bonus comes from your total level." : ""}</p>`
        : `<p class="hint">${state.classPlan === null
            ? "Reading the catalogue…"
            : "No class on your sheet casts spells. Take one from the compendium and its DC appears here."}</p>`}
      <p class="hint">⚠️ A <b>seal</b> is resisted at the Verum DC and not at any of these — Arcanum
        Veritas is its own Art, and it has its own tab now.</p>
    </section>

    <section class="card">
      <h3>Spell slots <span class="r"><button class="btn sm" data-act="slots-edit">Set</button></span></h3>
      ${rows || `<p class="hint">No slots set yet. Taking a casting class fills these in.</p>`}
      ${rows ? `<p class="hint">${slotsShort
        ? "<b>Pact Magic</b> — these come back on a <b>short</b> rest."
        : "These come back on a long rest."} Click a pip to spend one, click a spent one to hand it back.</p>` : ""}
    </section>

    ${spellbookCard(ch)}`;
}

// The book itself. Grouped by level, because that is how a caster looks for a spell, and each row
// carries the three things you need mid-turn: whether it is ready, whether it needs concentration,
// and whether it can be cast as a ritual instead of spending anything.
function spellbookCard(ch) {
  const book = rules.spellbook(ch);
  const slots = ch.spells?.slots || {};

  const row = s => {
    const lv = rules.spellLevel(s);
    const standing = rules.spellStanding(s);
    const castable = rules.spellCastable(s);
    const st = rules.SPELL_STANDING[standing];
    const toggles = standing === "known" || standing === "prepared";
    return `<div class="spl ${castable ? "on" : ""}">
      <button class="spl-s ${standing}" data-act="spell-stand" data-id="${esc(s.id)}"
        title="${esc(`${st.label} — ${st.hint}${toggles ? " Click to change." : ""}`)}"
        aria-label="${esc(st.label)}">${esc(st.short)}</button>
      <button class="spl-n" data-act="spell-open" data-id="${esc(s.id)}"
        title="Read it, and cast it">
        <b>${esc(s.name)}</b>
        <span>${[esc(s.school || ""), s.time ? esc(s.time) : "", s.range ? esc(s.range) : ""]
          .filter(Boolean).join(" · ")}</span>
      </button>
      <span class="spl-t">
        ${rules.spellIsConcentration(s) ? `<span class="tag k" title="Concentration">C</span>` : ""}
        ${rules.spellIsRitual(s) ? `<span class="tag" title="Can be cast as a ritual">R</span>` : ""}
        ${lv > 0 && castable && !rules.castingOptions(ch, lv).some(o => o.left)
          ? `<span class="tag warn" title="No slot left that can pay for it">no slot</span>` : ""}
      </span>
      <button class="x" data-act="spell-del" data-id="${esc(s.id)}"
        aria-label="Remove ${esc(s.name)}">×</button>
    </div>`;
  };

  const groups = book.levels.map(g => {
    const left = g.level > 0 && slots[g.level]
      ? `<span class="hint">${(slots[g.level].max || 0) - (slots[g.level].used || 0)}/${slots[g.level].max || 0} slots</span>`
      : "";
    return `<div class="spl-g">
      <div class="spl-lv"><b>${g.level === 0 ? "Cantrips" : `Level ${g.level}`}</b>${left}</div>
      ${g.spells.map(row).join("")}</div>`;
  }).join("");

  const c = book.counts;
  return `<section class="card">
      <h3>Spells <span class="r">
        ${c.total ? `<button class="btn sm" data-act="spell-clear"
          title="Set every levelled spell back to known — the start of a new day">New day</button>` : ""}
        <button class="btn sm pri" data-act="compendium" data-id="spell">+ Add</button></span></h3>
      ${c.total ? `<p class="hint">${c.total} spell${c.total === 1 ? "" : "s"}${c.cantrips ? ` · ${c.cantrips} cantrip${c.cantrips === 1 ? "" : "s"}` : ""}
          · <b>${c.ready}</b> prepared${c.always ? ` · ${c.always} always prepared` : ""}${c.granted ? ` · ${c.granted} granted` : ""}
          ${c.known ? ` · ${c.known} known and not ready` : ""}</p>
        <div class="spls">${groups}</div>
        <p class="hint">Click a spell to read it and cast it; casting spends the slot you choose, so
          upcasting is just picking a higher one. The chip on the left is how you have it — click it
          to move between <b>known</b> and <b>prepared</b>. Nothing here caps how many you may prepare:
          the number your class allows is in your class's own table, and the sheet does not guess it.</p>`
        : `<p class="hint">Nothing in your spells yet. <b>Add</b> searches the compendium — your DM's
          imported books included — and a cantrip arrives always prepared while everything else
          arrives as known, for you to prepare on the day.</p>`}
    </section>`;
}

function dreamPanel(ch) {
  const de = rules.dreamExhaustion(ch.dreamExhaustion);
  const score = rules.abilityScore(ch, "dream");
  return `<section class="card">
      <h3>Dream</h3>
      <div class="stats">
        <div class="stat"><b>${score}</b><i>Dream score</i></div>
        <div class="stat"><b>${sign(rules.abilityModifier(ch, "dream"))}</b><i>modifier</i></div>
        <div class="stat"><b>${rules.ownDreamDC(ch)}</b><i>your Dream DC</i></div>
        <div class="stat"><b>${rules.cognitiveSenseUses(ch)}</b><i>Cognitive Sense, per short rest</i></div>
      </div>
      <p class="hint">Your Dream score starts at 10 and rises only through a campaign event your DM records.
        ${rules.starForceEligible(ch) ? "<b>At 18 or more you are eligible for a Star Force epiphany</b> — which is your DM's to declare, never automatic." : ""}</p>
    </section>

    <section class="card">
      <h3>The four Dream skills</h3>
      <div class="stats">${["alter", "fabricate", "incept", "reveal"].map(id =>
        `<button class="stat btn-stat" data-act="roll-skill" data-id="${id}">
          <b>${sign(rules.skillTotal(ch, id))}</b><i>${esc(rules.SKILL_BY_ID[id].name)}</i></button>`).join("")}</div>
      <p class="hint">Crafting a dream item is the one exception: that check adds Intelligence as well
        — <b>${sign(rules.fabricateCrafting(ch))}</b> rather than ${sign(rules.fabricateGeneral(ch))}. Proficiency is never counted twice.</p>
    </section>

    <section class="card">
      <h3>Cognitive Saving Throw</h3>
      <button class="btn pri" data-act="roll-cogst">Roll · ${sign(rules.cognitiveSavingThrowBonus(ch))}</button>
      <p class="hint">Your Dream modifier plus the highest of your six standard ability modifiers.
        Proficiency is not added — a Cognitive Saving Throw is not a check.
        ${de.noDreamModifier ? `<b class="hot">Identity Drift — your Dream modifier is denied, so this
          save is the highest ability alone.</b>` : ""}</p>
    </section>

    <section class="card">
      <h3>Dream Exhaustion · ${de.level}/${rules.DREAM_EXHAUSTION_MAX} — ${esc(de.name)}</h3>
      ${de.level ? `<p class="de-now"><b>${de.penalty}</b> to every d20 test you make —
        <b>awake as well as dreaming</b>.
        ${de.noInspiration ? " No inspiration of any kind may be spent." : ""}
        ${de.dreamSaveDisadvantage ? " Disadvantage on Dream Saving Throws." : ""}
        ${de.noDreamModifier ? " Your Dream Score Modifier cannot be added to anything." : ""}</p>` : ""}
      <div class="ladder">${rules.DREAM_EXHAUSTION.slice(1).map(r => `
        <button class="rung ${r.level <= de.level ? "on" : ""}" data-act="de" data-id="${r.level}"
          title="${esc(r.name)}">${r.level}</button>`).join("")}
        <button class="btn sm" data-act="de" data-id="0">Clear</button></div>
      <p class="hint">Effects are cumulative, and the penalty deepens every level to −6.
        A long rest <b>without Dream Walking</b> removes one level — but only down to
        <b>${rules.DREAM_EXHAUSTION_REST_FLOOR}</b>. Levels above that do not come off with rest at all:
        they need a Sefirot Stasis, Hypnos's Meditation Chamber, the Dream Axis pool, or an ability
        that removes Dream Exhaustion by name.</p>
    </section>
    ${hollowingCard(ch)}`;
}

// Level 6 only. Every loss of consciousness is a Cognitive Saving Throw against being Hollowed, and
// the third Fracture is permanent — so this card counts them and says plainly that the DM confirms
// the last one. Nothing here Hollows the character on its own.
function hollowingCard(ch) {
  const h = rules.hollowingSave(ch);
  if (!h) return "";
  const pips = Array.from({ length: h.fracturesToHollow }, (_, i) =>
    `<span class="hol-pip ${i < h.fractures ? "on" : ""}"></span>`).join("");
  return `
    <section class="card hol-card">
      <h3>The Hollowing</h3>
      <p class="de-now"><b>${esc(h.trigger)}</b>, make a Cognitive Saving Throw against
        <b>DC ${h.dc}</b>. A failure is one Fracture. The third means you are Hollowed.</p>
      <button class="btn pri" data-act="roll-hollowing">Roll · ${sign(h.bonus)}</button>
      <p class="hint">${sign(h.parts.highestAbility)} highest ability
        ${h.dreamModifierDenied
          ? `· <b>no Dream modifier</b> (Identity Drift)`
          : `· ${sign(h.parts.dreamModifier)} Dream modifier`}
        · <b>${h.parts.dreamExhaustionPenalty}</b> Dream Exhaustion.</p>
      <div class="hol-track">${pips}
        <button class="btn sm" data-act="hfrac" data-d="-1">−</button>
        <button class="btn sm" data-act="hfrac" data-d="1">+</button>
        <span class="hint">${h.fractures} of ${h.fracturesToHollow} Fractures</span></div>
      ${h.hollowed
        ? `<p class="de-now"><b class="hot">Shattered — three Fractures. Your DM confirms the
            Hollowing; the sheet will not do it for you.</b></p>`
        : `<p class="hint">Fractures are <b>not</b> cleared by rest, hit dice or healing magic. They
            need a Dream Ability of 7th level or higher, a Dreamlike or Lucidlike item that mends, a
            Dream Lord inside your Node, or a god whose Authority the fiction violated.</p>`}
    </section>`;
}

// ── Ephemer's own systems, joined to the sheet ──────────────────────────
// These belong to the ACCOUNT rather than to the character — the DM grants a Cognition to a player
// — so they are read from the same routes the Arcanum Veritas builder reads, and the sheet is a
// second window onto one record rather than a second copy of it. Until now a player kept two tabs
// open to run one character: the Cognitive Saving Throw on this screen and the Cognitions it is
// rolled for on another.
// ── Cognitive Arts ──────────────────────────────────────────────────────
// The three Arts and what they are made of, in one place. They were scattered — the Verum DC sat
// among the spell slots as though a seal were a spell, and the Cognitions sat under Dream as though
// knowing one were a kind of exhaustion. They are one family: ⭐ **a Cognition is the material, and
// Arcanum Veritas, Ignition and the Paragon path are the three things you can do with it.**
function artsPanel(ch) {
  return `${veritasCard(ch)}
    ${cognitionsCard(ch)}
    ${learningCard(ch)}
    ${ignitionsCard()}
    ${paragonCard()}`;
}

function grimmPanel() {
  return grimmCard() || `<section class="card">
    <h3>${icon("grimm")} Grimm</h3>
    <p class="hint">Reading what your DM keeps…</p></section>`;
}

function veritasCard(ch) {
  return `<section class="card">
      <h3>${icon("saveDC")} Arcanum Veritas <span class="r">
        <a class="btn sm" href="../arcanum.html">Compose a seal</a></span></h3>
      <div class="stats">
        <button class="stat btn-stat" data-act="verum"><b>${rules.verumDC(ch)}</b><i>Verum DC</i></button>
        <div class="stat"><b>${sign(rules.sealAttackBonus(ch))}</b><i>Seal attack</i></div>
        <div class="stat"><b>${rules.sealUses(ch)}</b><i>Seals per long rest</i></div>
        <div class="stat"><b>${rules.ownDreamDC(ch)}</b><i>your Dream DC</i></div>
      </div>
      <p class="hint">A seal costs one use <b>and</b> a spell slot of 1st level or higher. The Verum
        DC — 8 + proficiency + your highest ability modifier + your Dream modifier — is what a
        <b>seal</b> is resisted at, and never what a published spell is; those have their own DC on
        the Spells tab. Seals per long rest is your proficiency bonus, and so is the number of
        inscriptions you may hold at once.</p>
    </section>`;
}

// An Ignition is written for one player and switched on by the DM, so a player who has none sees
// nothing rather than an empty promise. The Blaze Points it costs are the builder's to spend —
// the same line the Grimm card draws.
function ignitionsCard() {
  const mine = state.ignitions;
  if (!mine || !mine.length) return "";
  return `<section class="card">
      <h3>${icon("ignition")} Ignitions <span class="r">
        <a class="btn sm" href="../arcanum.html">Forge</a></span></h3>
      <div class="igns">${mine.map(i => `
        <div class="ign">
          <span class="ign-i" aria-hidden="true">${esc(i.icon || "✶")}</span>
          <span class="ign-n"><b>${esc(i.name)}</b>
            <span>${[i.template, i.activation].filter(Boolean).map(esc).join(" · ")}</span></span>
          ${i.rank ? `<span class="tag k">Rank ${esc(String(i.rank))}</span>` : ""}
        </div>
        ${(i.cognitions || []).length ? `<div class="ign-c">${(i.cognitions || []).map(id =>
          `<span class="chip">${esc(cognitionName(id))}</span>`).join("")}</div>` : ""}`).join("")}
      </div>
      <p class="hint">Written for you and opened by your DM. ⚠️ <b>Every Cognition an Ignition burns
        must be known at Learn Full</b> — the forge itself, and the Blaze Points it spends, are in the
        <a href="../arcanum.html">builder</a>.</p>
    </section>`;
}

const cognitionName = id =>
  (state.cognitions || []).find(c => c.id === id)?.name
  || String(id).replace(/-/g, " ").replace(/\b\w/g, m => m.toUpperCase());

// The Paragon path: three Devotions sworn, one of them held in the Deeper Burn. All of it is the
// DM's to open and the builder's to choose in — the sheet says where you stand.
function paragonCard() {
  const p = state.paragon;
  if (!p || !p.enabled) return "";
  const nameOf = id => (p.devotions || []).find(d => d.cognition === id)?.name || cognitionName(id);
  const open = (p.pilgrimage || []).find(x => x.status === "asked");
  return `<section class="card">
      <h3>${icon("paragon")} Paragon <span class="r">
        <a class="btn sm" href="../arcanum.html">Choose</a></span></h3>
      ${p.sworn?.length ? `<div class="chips">${p.sworn.map(id => `
        <span class="chip ${id === p.active ? "on" : ""}"
          title="${esc(id === p.active ? "Held in the Deeper Burn" : "Sworn")}">
          ${esc(nameOf(id))}${id === p.active ? " ✦" : ""}</span>`).join("")}</div>`
        : `<p class="hint">None sworn yet.</p>`}
      <p class="hint">${p.sworn?.length || 0} of ${p.max || 3} sworn${
        p.active ? ` · <b>${esc(nameOf(p.active))}</b> is held in the Deeper Burn` : ""}${
        (p.devotions || []).length ? ` · ${p.devotions.length} in your pool` : ""}.
        ${open ? `🧭 <b>A Pilgrimage is open</b> — you asked for
          <b>${esc(open.arrivingName || "")}</b>${open.leavingName ? `, leaving ${esc(open.leavingName)}` : ""},
          and your DM answers it in Admin.` : ""}</p>
    </section>`;
}

// ── Minions (CS-113) ────────────────────────────────────────────────────
// "Create extra character sheets and assign them as minions for another, have a tab for Minion
// Management for the main character" — the table's own words. Two halves, because two different
// things at this table are somebody's minion:
//
//   MINION SHEETS   ordinary `characters` rows carrying `ownerCharacterId`. Full sheets, opened and
//                   run like any other — the only difference is that they answer to somebody and
//                   are kept off the party roster and out of everyone's Cast To Ally picker.
//   SERVANTS        Gate of Caelum's souls, linked to a character by `characterId`.
//
// ⚠️ THE SERVANT HALF IS READ-ONLY HERE, AND THAT IS THE WHOLE DESIGN (Juan, 2026-11-30: "read +
// link, not run"). The Companion owns summoning, the Elite, Limbo, the slot costs and every HP —
// it implements that ruleset in full, and a second implementation on this tab would be exactly the
// "two answers to one question" the Grimm card below already refuses to become. So this lists them,
// says which character they answer to, and sends you there to act.
const vaultSoulKey = name =>
  "vault:" + String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Every soul on the account's roster for this Grimm, named, with whatever live state the Companion
// last synced. A vault soul is named by matching its key back to the statblock the DM serves; one
// the player wrote themselves carries its own name in `edits`.
function soulRoster(g) {
  const bag = state.grimmSouls?.grimms?.[g?.id] || {};
  const byKey = new Map((g?.servants || []).map(s => [vaultSoulKey(s.name), s.name]));
  return Object.entries(bag).map(([key, v]) => ({
    key,
    name: byKey.get(key) || v?.edits?.name || (key.startsWith("vault:") ? key.slice(6) : "A soul"),
    vault: key.startsWith("vault:"),
    characterId: v?.characterId ?? null,
    // Its own sheet, when it has one (CS-115) — not the same thing as who it answers to.
    sheetId: v?.sheetId ?? null,
    s: v?.state || {}, e: v?.edits || {},
  })).sort((a, b) => a.name.localeCompare(b.name));
}

// Where a soul stands, in the fewest words that are still true. `out` and `elite` are the
// Companion's own flags; `prep` is whether it was called up today.
function soulStands(r) {
  if (r.s.out) return { tag: r.s.elite ? "Elite, on the field" : "on the field", on: true };
  if (r.s.prep) return { tag: "prepared", on: false };
  return { tag: "in Limbo", on: false };
}

function minionPanel(ch) {
  const me = state.current;
  const g = ephemer.myGrimm();
  const mine = state.list || [];
  // A Servant's own sheet (CS-115) is a minion too — but it is listed under Servants, beside the soul
  // it IS, and not here as well: one creature, one row.
  const minions = mine.filter(c => c.ownerCharacterId === me.id && !c.servantSoul);
  // A sheet that could become one: mine, not me, not already somebody's, and not itself a commander.
  const commanders = new Set(mine.map(c => c.ownerCharacterId).filter(Boolean));
  const free = mine.filter(c => c.id !== me.id && c.ownerCharacterId == null && !commanders.has(c.id));
  const iAmAMinion = me.ownerCharacterId != null;
  const myCommander = iAmAMinion ? mine.find(c => c.id === me.ownerCharacterId) : null;

  const roster = g ? soulRoster(g) : [];
  const linked = roster.filter(r => r.characterId === me.id);
  const unlinked = roster.filter(r => r.characterId == null);
  const elsewhere = roster.filter(r => r.characterId != null && r.characterId !== me.id);

  return `
    ${iAmAMinion ? `<section class="card">
      <h3>${icon("grimm")} A minion</h3>
      <p class="hint"><b>${esc(me.name)}</b> answers to <b>${esc(myCommander?.name || "another character")}</b>.
        It is kept off the party roster, and only <b>${esc(myCommander?.name || "its commander")}</b>'s
        seals can reach it — that is all being a minion changes; the sheet is otherwise an ordinary one.</p>
      <button class="btn sm" data-act="minion-free" data-id="${me.id}">Set it free</button>
    </section>` : ""}

    <section class="card">
      <h3>${icon("character")} Minion sheets <span class="r">${
        free.length && !iAmAMinion
          ? `<button class="btn sm" data-act="minion-add">Assign one</button>`
          : ""}</span></h3>
      ${minions.length ? `<div class="mnl">${minions.map(c => `
        <div class="mn">
          <b>${esc(c.name)}</b>
          <span>level ${c.level}${c.sheet?.classes?.length
            ? ` · ${esc(c.sheet.classes.map(x => x.name).filter(Boolean).join(", "))}` : ""}</span>
          <i>${c.sheet ? `${c.sheet.hp ?? "—"}/${rules.maxHp({ ...c.sheet, level: c.level })} HP` : ""}</i>
          <button class="btn sm" data-act="pick-one" data-id="${c.id}">Open</button>
          <button class="x" data-act="minion-free" data-id="${c.id}"
            title="Stop it answering to ${esc(me.name)}" aria-label="Free this minion">×</button>
        </div>`).join("")}</div>`
      : `<p class="hint">${iAmAMinion
          ? "A minion does not command minions of its own."
          : free.length
            ? `None yet. <b>Assign one</b> turns one of your other characters into a minion of
               <b>${esc(me.name)}</b> — it keeps its own full sheet and simply answers to this one.`
            : `None. Make another character first (the <b>＋</b> beside the character picker), and it
               can then be assigned here as a minion of <b>${esc(me.name)}</b>.`}</p>`}
      ${minions.length ? `<p class="hint">A minion keeps its own sheet, its own rolls and its own
        everything — being one only means it answers to <b>${esc(me.name)}</b>, stays off the party
        roster, and is offered as a seal's target to <b>${esc(me.name)}</b> alone.</p>` : ""}
    </section>

    ${g?.id === SERVANT_GRIMM ? `<section class="card">
      <h3>${icon("grimm")} Servants <span class="r">${
        // Every soul still without a sheet that this press would take: this character's own, and the
        // unassigned ones it would assign here first (CS-119). A soul with an archived sheet is not
        // counted — it has one, put away.
        (() => { const n = roster.filter(r => !r.sheetId && (r.characterId === me.id || r.characterId == null)).length;
          return n && !iAmAMinion ? `<button class="btn sm" data-act="soul-sheet-all"
            title="Give every Servant here and every unassigned one its own sheet">Give ${n === 1 ? "it a sheet" : `all ${n} sheets`}</button>` : ""; })()}
        <a class="btn sm" href="../grimms/">Open the Companion</a></span></h3>
      ${roster.length ? `
        ${linked.length ? `<div class="mnl">${linked.map(r => {
          const st = soulStands(r);
          return `<div class="mn soul${st.on ? " out" : ""}">
            <b>${esc(r.name)}</b>
            <span>${esc(st.tag)}${r.e.cr ? ` · CR ${esc(String(r.e.cr))}` : ""}</span>
            <i>${r.s.hp != null ? `${r.s.hp} HP` : ""}</i>
            ${r.sheetId && !mine.some(c => c.id === r.sheetId)
              // Its sheet is archived (CS-117) — still its sheet, and the way back is here.
              ? `<button class="btn sm" data-act="char-restore" data-id="${r.sheetId}"
                  title="Its sheet is archived — bring it back">Restore sheet</button>`
              : r.sheetId
              ? `<button class="btn sm" data-act="pick-one" data-id="${r.sheetId}"
                  title="Its own sheet — the soul, as a character">Open</button>`
              : `<button class="btn sm" data-act="soul-sheet" data-id="${esc(r.key)}"
                  title="Give it its own character sheet, seeded from its vault note">Give it a sheet</button>`}
            ${r.sheetId ? "" : `<button class="x" data-act="soul-link" data-id="${esc(r.key)}" data-to=""
              title="Stop it answering to ${esc(me.name)}" aria-label="Unlink">×</button>`}
          </div>`;
        }).join("")}</div>
        ${linked.some(r => r.sheetId) ? `<p class="hint">A soul with its own sheet stays assigned — it
          moves with its soul and never goes free, or it would land on the party roster as an eighth
          player.</p>` : ""}` : `<p class="hint">None of your souls answer to <b>${esc(me.name)}</b> yet.</p>`}

        ${unlinked.length ? `<div class="zone-h sm"><h4>Not yet assigned</h4></div>
          <div class="mnl">${unlinked.map(r => `
            <div class="mn soul dim">
              <b>${esc(r.name)}</b>
              <span>${esc(soulStands(r).tag)}</span>
              <button class="btn sm" data-act="soul-link" data-id="${esc(r.key)}" data-to="${me.id}"
                >Assign to ${esc(me.name)}</button>
            </div>`).join("")}</div>
          <p class="hint">Every soul recorded before this tab existed is here — the roster has always
            belonged to the <b>account</b>, so nothing knew which character it answered to. Assigning
            one changes nothing about it except the answer to that question.</p>` : ""}

        ${elsewhere.length ? `<p class="hint">${elsewhere.length} more answer${
          elsewhere.length === 1 ? "s" : ""} to another of your characters.</p>` : ""}

        <p class="hint">⚠️ <b>Read-only here, on purpose.</b> Preparing, summoning, the Elite, hit
          points and Limbo all live in the <a href="../grimms/">Companion</a>, which owns those rules
          — this tab says which of them are yours and where they stand, so you can read it without
          leaving your character.</p>`
      : `<p class="hint">No souls on your roster yet. Record them in the
          <a href="../grimms/">Companion</a> and they appear here to be assigned.</p>`}
    </section>` : ""}

    ${g?.id === TROOP_GRIMM ? `<section class="card">
      <h3>${icon("grimm")} Troops</h3>
      <p class="hint">White Rabbit's <b>Umbra Platoon</b> is not here yet, and the reason is worth
        stating: unlike Servants, a troop has <b>never been saved to the server</b> — the platoon
        lives in the Companion's own browser storage, so no other page can read it. Giving troops
        this tab means syncing them first, the way Servants were synced in October.</p>
    </section>` : ""}`;
}

// Which Grimm each card belongs to (Juan, 2026-12-01: "only show servants for Salomon, only show
// troops for Grizzly"). Keyed on the GRIMM rather than the character's name, because a Grimm is
// assigned to the account and Servants and Troops are that Grimm's own mechanics — Gate of Caelum
// commands souls, White Rabbit fields the Umbra Platoon. Every other account sees Minion sheets only.
const SERVANT_GRIMM = "gate-of-caelum";
const TROOP_GRIMM = "white-rabbit";

// The Grimm, as the sheet needs it and no further. ⭐ The live state — which slots are spent, which
// stage it is in, what is loaded out — belongs to the Companion, which owns it and keeps it in that
// browser; copying it here would make two answers to one question. What the sheet shows is the part
// that is NOT the Companion's: the DM's chains, what the DM has revealed, and how many souls are on
// the roster — the three things a player currently opens another tab to read.
function grimmCard() {
  if (state.grimmData === null && state.grimmState === null) return "";
  const g = ephemer.myGrimm();
  if (!g) {
    // The DM, or an account no Grimm is written for. The Admin page is where the DM reads all eight.
    return state.grimmData ? `<section class="card">
      <h3>${icon("grimm")} Grimm</h3>
      <p class="hint">No Grimm is assigned to <b>${esc(state.me?.username || "this account")}</b>.
        Your DM assigns one on your own page in <a href="../admin/#/players">Admin › Players</a>,
        and it appears here as soon as they have.</p>
    </section>` : "";
  }

  const chains = Number(state.grimmState?.chains?.[g.id]) || 0;
  const toggles = state.grimmState?.toggles?.[g.id] || {};
  const souls = Object.keys(state.grimmSouls?.grimms?.[g.id] || {}).length;

  const reveal = (on, label, name, note) => `<div class="rev ${on ? "on" : ""}">
    <span class="rev-k">${esc(label)}</span>
    <b>${on ? esc(name || "revealed") : "not yet"}</b>
    <span class="hint">${esc(on ? note : "your DM has not revealed it")}</span></div>`;

  return `<section class="card grimm" style="--gh:${esc(g.hue || "var(--accent)")}">
      <h3>${icon("grimm")} ${esc(g.name)} <span class="r">
        <a class="btn sm" href="../grimms/">Open the Companion</a></span></h3>
      <p class="hint">Grimm of <b>${esc(g.user || g.short || "")}</b>${
        g.forms?.invoked ? ` · Invoked as <b>${esc(g.forms.invoked)}</b>` : ""}${
        g.forms?.awakened ? ` · Awakened as <b>${esc(g.forms.awakened)}</b>` : ""}</p>

      ${grimmSlots(g)}

      <div class="chainrow" title="The Three Chains — your DM keeps them">
        <span class="chainrow-k">The Three Chains</span>
        <span class="chainpips">${[1, 2, 3].map(i =>
          `<span class="chainpip ${i <= chains ? "on" : ""}" aria-hidden="true"></span>`).join("")}</span>
        <b>${chains}/3</b>
        <span class="hint">${chains >= 3 ? "all three hold" : chains ? "broken" : "every chain is broken"}</span>
      </div>

      <div class="revs">
        ${reveal(toggles.shackle === true, "Shackle Break", g.shackle?.name,
          "yours to use when the stage allows it")}
        ${reveal(toggles.shift === true, "Reality Shift", g.shift?.name,
          "yours to use — the Companion has its page")}
      </div>

      ${souls ? `<p class="hint">${souls} soul${souls === 1 ? "" : "s"} on your roster.
        Preparing them, and everything they carry, is in the Companion.</p>` : ""}

      ${grimmAbilities(g, toggles)}

      <p class="hint">Your slots, your stage and your loadout live in the
        <a href="../grimms/">Companion</a>, which is where they are spent — what is here is what your
        Grimm can do and what your DM keeps, so you can read it without leaving your character.</p>
    </section>`;
}

// The Grimm Slots as they stand, shared with the Companion through a row rather than guessed at
// (Juan, 2026-11-17: "a Grimm Slots tracker that syncs with their companion page"). ⭐ Every number
// here was computed by the server — how many slots the stage has, how many are left, which order
// the temporary ones go in. This page holds none of those rules, so it cannot drift from the
// Companion by holding a stale version of one.
//
// What is NOT here is Force the Grimm, and the reason is honest rather than lazy: it buys a slot
// with a point of Exhaustion, and the Grimm's Exhaustion is still the Companion's own. A button
// here would take the slot and quietly drop the cost.
function grimmSlots(g) {
  const live = ephemer.myLive(g.id);
  if (!live) return `<div class="gsl"><span class="chainrow-k">Grimm Slots</span>
    <span class="hint">Open the <a href="../grimms/">Companion</a> once and they appear here.</span></div>`;

  const pip = (i, used, temp) => `<button class="gsl-pip${temp ? " temp" : ""}${i < used ? " used" : ""}"
    data-act="grimm-slot" data-delta="${i < used ? -1 : 1}"
    title="${i < used ? "Spent — click to give it back" : "Click to spend it"}${temp ? " · temporary, bought by forcing the Grimm" : ""}"></button>`;

  const pips = [
    ...Array.from({ length: live.base }, (_, i) => pip(i, live.used, false)),
    ...Array.from({ length: live.temp }, (_, i) => pip(i, live.tempUsed, true)),
  ].join("");

  return `<div class="gsl">
    <div class="chainrow"><span class="chainrow-k">Grimm Slots</span>
      <b>${live.left}/${live.total}</b>
      <span class="hint">${esc(AB_STAGE[live.stage] || live.stage)}${
        live.familiar ? " · Familiar form — slot abilities are unavailable" : ""}</span></div>
    <div class="gsl-pips">${pips || `<span class="hint">A Dormant Grimm has no slots.</span>`}</div>
    <p class="hint">Spend and give back here or in the <a href="../grimms/">Companion</a> — it is one
      tracker. Forcing the Grimm, a Long Rest and the round are the Companion's, which is where the
      Exhaustion they cost is kept.</p>
  </div>`;
}

// What this Grimm can do, grouped the way the Companion groups it (Juan, 2026-11-17: "Add
// abilities"). ⭐ What is deliberately NOT here is the LOADOUT — which of these is socketed right
// now, what a slot has left, which stage the Grimm is standing in. That is live state the Companion
// owns in its own browser, and a stale second copy of it at the table is worse than none. So this
// is the pool: what the abilities say and at which stage each one opens, which is the part a player
// was leaving their character to go and read.
const AB_KINDS = [["core", "Core"], ["passive", "Passive"], ["active", "Active"],
  ["super", "Special"], ["other", "Other"], ["shackle", "Shackle Break"]];
const AB_STAGE = { dormant: "Dormant", invoked: "Invoked", chained: "Chained",
  awakened: "Awakened", unveiled: "Unveiled", additional: "Additional" };
const AB_ORDER = ["dormant", "invoked", "chained", "awakened", "unveiled", "additional"];

function grimmAbilities(g, toggles) {
  // Exactly the Companion's rule (`abilitiesOf` in grimms/js/core.js): open unless the DM has
  // switched this one off, and a Shackle Break only once it is revealed. A player's copy of the data
  // has an unrevealed Break cut out of it before it is served — this check is what keeps the DM's
  // own copy honest, since the DM is served every one.
  const all = (g.abilities || []).filter(a =>
    toggles["a:" + a.id] !== false && (a.kind !== "shackle" || toggles.shackle === true));
  // The Break is a field of its own in the data. The Companion merges it into the ability list on
  // load; this page never runs that, so it does the same here.
  if (g.shackle && toggles.shackle === true && !all.some(a => a.kind === "shackle"))
    all.push(g.shackle);
  if (!all.length) return "";

  const groups = AB_KINDS
    .map(([k, label]) => [label, all.filter(a => (a.kind || "other") === k)])
    .filter(([, list]) => list.length);
  // Anything the data calls by a kind this page has never heard of still belongs to the player.
  const known = new Set(AB_KINDS.map(([k]) => k));
  const rest = all.filter(a => !known.has(a.kind || "other"));
  if (rest.length) groups.push(["Other", rest]);

  const n = all.length;
  return `<div class="gab">
    <div class="chainrow"><span class="chainrow-k">Abilities</span>
      <b>${n}</b><span class="hint">open to you — the DM keeps the rest</span></div>
    ${groups.map(([label, list]) => `<div class="gab-grp">
      <div class="zone-h sm"><h4>${esc(label)}</h4></div>
      <div class="abl">${list
        .slice().sort((a, b) => AB_ORDER.indexOf(a.stage) - AB_ORDER.indexOf(b.stage))
        .map(abilityRow).join("")}</div></div>`).join("")}
  </div>`;
}

// `feat-open` is the sheet's own one-line toggle — it opens the row it was clicked in and does
// nothing else — so this borrows it rather than adding a second handler that would say the same.
function abilityRow(a) {
  const stage = a.stage === "shackle" ? "" : AB_STAGE[a.stage] || a.stage || "";
  return `<div class="ab3"><div class="ab3-h" data-act="feat-open">
      <span class="nm">${esc(a.name)}</span>
      ${a.action ? `<span class="tag">${esc(a.action)}</span>` : ""}
      ${a.cost ? `<span class="tag" title="${a.cost} Grimm Slot${a.cost > 1 ? "s" : ""}">${a.cost} slot${a.cost > 1 ? "s" : ""}</span>` : ""}
      ${stage ? `<span class="tag">${esc(stage)}</span>` : ""}
    </div>
    <div class="ab3-b md">${ephemer.grimmProse(a.text)}</div></div>`;
}

function cognitionsCard() {
  const mine = state.cognitions;
  if (mine === null) return `<section class="card">
      <h3>${icon("cognition")} Cognitions</h3>
      <p class="hint">Reading what your DM has opened…</p></section>`;

  const byCat = new Map();
  for (const c of mine) {
    const k = ephemer.categoryOf(c) || "other";
    if (!byCat.has(k)) byCat.set(k, []);
    byCat.get(k).push(c);
  }
  const groups = [...byCat.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([cat, list]) => `<div class="cogs-g">
      <div class="zone-h sm"><h4>${esc(cat === "other" ? "Uncategorised" : cat)}</h4></div>
      <div class="cogs">${list.sort((a, b) => a.name.localeCompare(b.name)).map(c => `
        <a class="cog ${esc(ephemer.categoryOf(c))}" href="../arcanum.html"
          title="${esc(`${c.name} — Tier ${c.tier || "?"}${c.opposing ? `, opposed by ${c.opposing}` : ""}${
            c.ready ? "" : " · your DM has not opened this one for reading yet"}`)}">
          ${icon(c.fa || "cognition")}<b>${esc(c.name)}</b><em>${esc(c.tier || "")}</em>
          ${c.ready ? "" : `<span class="tag">held</span>`}</a>`).join("")}</div>
    </div>`).join("");

  return `<section class="card">
      <h3>${icon("cognition")} Cognitions <span class="r">
        <span class="tag">${mine.length}</span></span></h3>
      ${state.ephemerError ? `<p class="hint hot">${esc(state.ephemerError)}</p>` : ""}
      ${mine.length ? groups + `<p class="hint">Your DM grants these to <b>you</b>, not to one
          character — they follow your account. Open one in the
          <a href="../arcanum.html">builder</a> to read it and to compose with it.
          A <b>held</b> one is yours and not yet readable.</p>`
        : `<p class="hint">None yet. Your DM opens a Cognition once you have mastered it — the
          tracker below is what tells them you are close.</p>`}
    </section>`;
}

function learningCard(ch) {
  const rows = state.learning;
  if (rows === null) return "";
  const going = rows.filter(l => l.depth < 4);
  const done = rows.filter(l => l.depth === 4);

  const row = l => `<div class="lrn">
    <b>${esc(l.name)}</b>
    <span class="lpips">${[1, 2, 3, 4].map(i =>
      `<button class="pip ${i <= l.depth ? "used" : ""}" data-act="learn-depth"
        data-id="${esc(l.name)}" data-i="${i === l.depth ? i - 1 : i}"
        title="${esc(rules.COGNITION_DEPTH_NOTE[i])}"
        aria-label="${esc(l.name)} ${i} of 4"></button>`).join("")}</span>
    <em>${l.depth}/4 · ${esc(l.depth === 4
      ? "mastered — waiting for your DM to open it"
      : rules.COGNITION_DEPTH_NOTE[l.depth])}</em>
    <button class="x" data-act="learn-drop" data-id="${esc(l.name)}"
      aria-label="Stop tracking ${esc(l.name)}">×</button>
  </div>`;

  const ladder = rules.cognitionLadder();
  return `<section class="card">
      <h3>${icon("dream")} Learning <span class="r">
        <button class="btn sm pri" data-act="roll-learn"
          title="1d20 + your Dream modifier">Roll · ${sign(rules.cognitionUnderstandingBonus(ch))}</button>
        </span></h3>
      ${going.length ? `<div class="lrns">${going.map(row).join("")}</div>`
        : `<p class="hint">Nothing in progress.</p>`}
      <form class="adder" data-act="learn-add">
        <input class="txt" id="lrnName" list="lrnNames" maxlength="40" autocomplete="off"
          placeholder="A Cognition you have begun to learn" aria-label="Cognition name" required>
        <datalist id="lrnNames">${(state.learnNames || [])
          .filter(n => !rows.some(l => l.name.toLowerCase() === n.toLowerCase()))
          .map(n => `<option value="${esc(n)}"></option>`).join("")}</datalist>
        <button class="btn sm" type="submit">Track</button>
      </form>

      ${done.length ? `<div class="zone-h sm"><h4>Mastered — waiting for your DM</h4></div>
        <div class="lrns">${done.map(row).join("")}</div>` : ""}

      <div class="zone-h sm"><h4>What it takes</h4></div>
      <div class="dcs">${ladder.map(t => `
        <div class="dcrow ${t.needsEpiphany ? "epi" : ""}">
          <i>Tier ${esc(t.tier)}</i>
          ${t.steps.map(s => `<span title="${esc(s.threshold)}"><em>${esc(s.threshold === "threshold" ? "past ½" : s.threshold)}</em><b>${s.dc}</b></span>`).join("")}
        </div>`).join("")}</div>
      <p class="hint">1d20 + your Dream modifier against the DC for the Tier you are after.
        ⚠️ <b>Tier III and above cannot be finished by rolling</b> — the last step is an Epiphany
        your DM declares. The Tier of a Cognition you have not been granted is not sent to your
        browser, so read the row your DM names.
        Reaching 4/4 tells them you are ready; <b>opening it is still theirs</b>.</p>
    </section>`;
}

// The costs the campaign actually uses — the standard three, plus the nonstandard categories the
// rulesets add (Quick Action, Grand Action, Pair Action) and the ones that cost nothing at all.
export const ACTION_COST = {
  action: "Action", bonus: "Bonus", reaction: "Reaction", quick: "Quick", grand: "Grand",
  pair: "Pair", free: "Free", passive: "Passive",
};

// ── Gear ────────────────────────────────────────────────────────────────
// The slots from Equipment Ruleset.md, in its order, with the three columns Zariel's own Equipment
// note keeps: the item, whether it is magical, and whether it is attuned.
// What an item is doing, in the fewest words that are still true: its effects while they are in
// force, and a greyed version of them while they are not, because "this ring does nothing right now"
// is a thing a player needs to be able to see without taking it off to check.
// Conditional effects, as switches (CS-092). The sheet cannot see the sky, your off hand, or how
// badly you are hurt — so it does not pretend to. Each one sits here with its condition in the
// entry's own words and a switch beside it: armed, it is an ordinary effect and reaches every
// total, tooltip and roll breakdown on the sheet; disarmed, it costs nothing anywhere.
//
// The card only exists when something on the character has a condition, which on most sheets is
// never. It is the one place in this app where the honest answer was a question rather than a
// calculation.
function conditionalCard(ch) {
  const list = rules.conditionalEffects(ch);
  if (!list.length) return "";
  const armedButDead = list.filter(c => c.on && !c.live);
  return `<section class="card">
      <h3>${icon("effect")} Only when…</h3>
      <div class="conds">${list.map(c => `
        <button class="cond ${c.on ? "on" : ""}${c.on && !c.live ? " dead" : ""}"
          data-act="fx-when" data-id="${esc(c.where)}" data-i="${c.fx}"
          title="${esc(c.item.name)} — ${esc(c.on ? "in force; click to switch it off"
            : "not counting; click to arm it")}">
          <span class="cond-w">${esc(c.when)}</span>
          <span class="cond-n">${sign(c.amount)} ${esc(targetLabel(c.target))}</span>
          <em>${esc(c.item.name)}</em>
        </button>`).join("")}</div>
      <p class="hint">Arm one while its condition holds and it counts everywhere at once, named in
        the breakdown. Switch it off and it is worth nothing — which is why it starts off.
        ${armedButDead.length ? `<b class="hot">${armedButDead.length === 1
          ? "One armed effect is not in force"
          : `${armedButDead.length} armed effects are not in force`}</b> — the item is in the pack,
          unattuned, or Dreamlike while you are awake.` : ""}</p>
    </section>`;
}

function itemLine(ch, r) {
  const fx = rules.itemEffectList(r.item);
  const live = rules.itemIsActive(ch, r.item, r.where);
  // A derived one is printed at what it is worth RIGHT NOW, with the short form of where it comes
  // from after it — "+4 AC 2×PB" — since the number alone would look typed.
  // A conditional effect that has not been armed is shown IN PARENTHESES — the item can do it,
  // it is not doing it now. Spelling the condition out here would cost the line its density; it is
  // one tap away on the "Only when…" card, which is where you arm it.
  const bits = fx.map(e => {
    const s = `${sign(rules.modifierAmount(ch, e))} ${targetLabel(e.target)}${
      e.from ? ` ${rules.derivationShort(e)}` : ""}`;
    return e.when && !e.on ? `(${s})` : s;
  });
  if (r.item.qty > 1) bits.unshift(`×${r.item.qty}`);
  if (r.item.weight) bits.push(`${rules.itemWeightTotal(r.item)} lb`);
  if (!bits.length) return r.item.notes ? esc(r.item.notes) : "";
  return `<span class="${fx.length && !live ? "off" : ""}">${esc(bits.join(" · "))}</span>${
    fx.length && !live ? ` <span class="tag">not in force</span>` : ""}`;
}

// The charge chip: one click spends one. Mid-session that is the whole interaction, and burying it
// in a dialog would mean opening a dialog every time somebody waves a wand.
function chargeChip(r) {
  const c = rules.itemCharges(r.item);
  if (!c) return "";
  return `<button class="chg ${c.left ? "" : "out"}" data-act="item-use" data-id="${esc(r.where)}"
    ${c.left ? "" : "disabled"}
    title="${esc(`${c.left} of ${c.max} charges left · ${rules.RECHARGE_BY_ID[c.recharge].label}${
      c.left ? " · click to spend one" : ""}`)}">${c.left}/${c.max}</button>`;
}

// An item that was read out of the vault keeps the link it came from, and the row offers it as a
// place to go. Rendered as a link only when it really is one: the field accepts whatever is typed,
// and a half-finished URL must never become a clickable anchor.
const vaultHref = v =>
  /^https:\/\/publish\.obsidian\.md\/[^"'<>\s]+$/i.test(String(v || "")) ? String(v) : "";
const vaultLink = it => {
  const href = vaultHref(it?.vault);
  return href
    ? `<a class="pipx lnk" href="${esc(href)}" target="_blank" rel="noopener noreferrer"
        title="Read its entry in the vault">${icon("vault")}</a>`
    : "";
};

// Where an item stands on the dream axis, as one pip that CYCLES — of Ephemer → Dreamlike →
// Lucidlike → back. Three states will not fit a square that lights up, and a select in the middle
// of a flag strip would be the only dropdown on the Gear tab; the glyph changes with the state and
// the tooltip names it, which is how the rest of this strip already works.
const dreamPip = (slotId, it) => {
  const kind = rules.itemDream(it);
  const d = rules.DREAM_BY_ID[kind];
  return `<button class="pipx ${kind ? "dream" : ""}${kind === "lucidlike" ? " lucid" : ""}"
    data-act="slot-dream" data-id="${esc(slotId)}"
    title="${esc(`${d.name} — ${d.hint} Click to change.`)}">${icon(kind === "lucidlike" ? "lucid" : "dream")}</button>`;
};

function gearPanel(ch) {
  const att = rules.attunement(ch, { inInsomnia: state.inInsomnia });
  const row = s => {
    const it = (ch.equipment || {})[s.id] || {};
    const filled = !!it.name;
    const r = { item: it, where: `slot:${s.id}`, slot: s.id };
    const line = filled ? itemLine(ch, r) : "";
    return `<div class="slot ${filled ? "on" : ""}">
      <span class="slot-i" title="${esc(s.eg)}">${icon("slot." + s.id)}</span>
      <span class="slot-n">${esc(s.name)}</span>
      <button class="slot-v" data-act="slot-edit" data-id="${s.id}"
        title="${filled ? esc(it.notes || s.eg) : esc(s.eg)}">${filled
          ? `<b>${esc(it.name)}</b>${line ? `<span>${line}</span>` : ""}`
          : `<em>empty</em>`}</button>
      ${filled ? chargeChip(r) : `<span></span>`}
      ${filled ? `<span class="slot-f">
          ${vaultLink(it)}
          <button class="pipx ${it.magical ? "on" : ""}" data-act="slot-flag" data-id="${s.id}" data-k="magical"
            title="Magical">${icon("effect")}</button>
          <button class="pipx ${it.attuned ? "on" : ""}" data-act="slot-flag" data-id="${s.id}" data-k="attuned"
            title="${it.requiresAttunement ? "Attuned — this one needs it to work" : "Attuned"}">${icon("attunement")}</button>
          ${dreamPip(s.id, it)}
        </span>` : `<span class="slot-f"></span>`}
    </div>`;
  };

  const worn = rules.slotsFor(ch, rules.WORN_SLOTS).map(row).join("");
  const wielded = rules.slotsFor(ch, rules.WIELDED_SLOTS).map(row).join("");
  const anatomy = rules.WORN_SLOTS.filter(s => s.optional);

  // One group per POOL, and a Lucidlike item is in both of them — it pays into both, so showing it
  // once would hide half its cost. The repeat is tagged `both` rather than left to look like a
  // duplicate, and only the Dreamlike chips go quiet while awake: a Lucidlike item is in force in
  // Ephemer, which is the entire difference between the two kinds.
  const attRow = (list, cap, label, insomnia) => {
    const sleeping = insomnia && !state.inInsomnia;
    return `
    <div class="attn-grp ${insomnia ? "dream" : ""}">
      <div class="attn-h"><b>${label}</b><span>${list.length}/${cap}</span>
        ${sleeping && list.some(rules.isDreamlike)
          ? `<span class="tag">Dreamlike ones inactive while awake</span>` : ""}</div>
      ${list.length ? `<div class="chips">` + list.map(i => {
        const lucid = rules.isLucidlike(i);
        return `<span class="chip ${sleeping && !lucid ? "dim" : "on"}${lucid ? " lucid" : ""}"
          title="${esc(rules.DREAM_BY_ID[rules.itemDream(i)].hint)}">${esc(i.name)}${
          lucid ? `<em>both</em>` : ""}</span>`;
      }).join("") + `</div>`
        : `<p class="hint">None.</p>`}
    </div>`;
  };

  // Bonded and costing nothing — Juan, 2026-11-03: "no attunement require means it does not take a
  // attunement slot". The group only appears when there is one, because on most sheets there is
  // not; but when there is, it is SHOWN rather than quietly left out of the count. A slot that goes
  // uncharged without being mentioned is how a player stops believing the number above it.
  const freeRow = list => !list.length ? "" : `
    <div class="attn-grp">
      <div class="attn-h"><b>Costs no slot</b><span>${list.length}</span></div>
      <div class="chips">${list.map(i => {
        const dark = rules.isDreamlike(i) && !state.inInsomnia;
        return `<span class="chip ${dark ? "dim" : "on"}"
          title="Needs no attunement, so it draws on neither pool.${
            dark ? " Dreamlike, so it is still inactive while you are awake." : ""}"
          >${esc(i.name)}</span>`;
      }).join("")}</div>
    </div>`;

  return `<section class="card">
      <h3>${icon("gear")} Worn <span class="r">
        <button class="btn sm" data-act="anatomy">Body slots</button></span></h3>
      <div class="slots2">${worn}</div>
      ${anatomy.every(s => !(ch.anatomy || []).includes(s.id))
        ? `<p class="hint">Tail, Wings and Horn are off by default — turn on the ones you have.</p>` : ""}
    </section>

    <section class="card">
      <h3>${icon("attack")} Wielded</h3>
      <div class="slots2">${wielded}</div>
      <p class="hint">One item per slot. A ring is a Bonus Action to swap, a worn item an Action,
        and unattuning waits for a Short Rest.</p>
    </section>

    <section class="card">
      <h3>${icon("attunement")} Attunement</h3>
      ${attRow(att.onBaseline, att.baseline, "Attuned", false)}
      ${attRow(att.onInsomnia, rules.ATTUNEMENT_INSOMNIA, "Dream attuned", true)}
      ${freeRow(att.free)}
      ${att.over ? `<p class="hint hot">${att.over} more than your slots allow — choose which are active.</p>` : ""}
      ${att.insomniaOver ? `<p class="hint hot">${att.insomniaOver} more than Insomnia's three allow.</p>` : ""}
      <p class="hint">Three slots, and three more in Insomnia. A <b>Dreamlike</b> item takes one of
        the Insomnia three and does nothing while you are awake; a <b>Lucidlike</b> one works in
        both planes and so takes <b>one of each</b>, which is why it is listed twice.
        Leaving Insomnia never breaks an attunement. An item that <b>needs no attunement</b> costs
        no slot in either pool, whichever plane it belongs to.</p>
    </section>

    ${conditionalCard(ch)}

    <section class="card">
      <h3>${icon("compendium")} Carried <span class="r">
        <button class="btn sm" data-act="vault-add"
          title="Read an item out of the vault — its weight, charges, effects and features in one go"
          >${icon("vault")} From the vault</button>
        <button class="btn sm" data-act="carry-add">Add</button></span></h3>
      ${(ch.carried || []).length ? `<div class="carry">` + ch.carried.map((it, i) => {
        const r = { item: it, where: `pack:${i}`, index: i };
        const line = itemLine(ch, r);
        return `<div class="carry-r">
          <button class="carry-n" data-act="item-edit" data-id="${esc(r.where)}"
            title="${esc(it.notes || "Open it")}">
            <b>${esc(it.name)}</b>${line ? `<span>${line}</span>` : ""}</button>
          ${chargeChip(r)}
          ${vaultLink(it)}
          <button class="btn sm" data-act="item-equip" data-id="${esc(r.where)}"
            title="Put it in a slot, where its effects count">Equip</button>
          <button class="x" data-act="carry-del" data-id="${i}" aria-label="Remove ${esc(it.name)}">×</button>
        </div>`;
      }).join("") + `</div>`
        : `<p class="hint">Nothing carried but not equipped. An item only grants its effects from a
          slot — carrying a ring in your pack has never done anything.</p>`}
    </section>

    ${purseCard(ch)}`;
}

// Coin and what it all weighs. The encumbrance thresholds are the OPTIONAL 5e rule, so the card
// names the band you are in and never touches a single number because of it.
function purseCard(ch) {
  const w = rules.carriedWeight(ch);
  const enc = rules.encumbrance(ch);
  return `<section class="card">
      <h3>${icon("gear")} Coin and load</h3>
      <div class="coins">${rules.COINS.map(c => `
        <label class="coin"><span>${esc(c.short)}</span>
          <input class="txt" type="number" min="0" max="999999" data-act="coin" data-id="${c.id}"
            value="${Number(ch.coins?.[c.id]) || 0}" aria-label="${esc(c.name)}"></label>`).join("")}
      </div>
      <div class="stats">
        <div class="stat"><b>${rules.coinTotalGp(ch.coins)}</b><i>gold piece value</i></div>
        <div class="stat"><b>${w.total}</b><i>pounds carried</i></div>
        <div class="stat"><b>${enc.capacity}</b><i>your capacity</i></div>
      </div>
      <p class="hint">${w.items} lb of gear and ${w.coins} lb of coin — fifty coins to the pound,
        whatever they are made of.
        ${enc.band === "none"
          ? `Encumbered above ${enc.encumbered} lb and heavily above ${enc.heavilyEncumbered} lb, under the optional rule.`
          : `<b class="hot">${esc(enc.label)}</b> under the optional rule — the sheet says so and changes nothing.`}</p>
    </section>`;
}

// Everything that is simply TRUE of this character, as opposed to running out — a worn item's
// bonus, a permanent ability bump, an effect somebody wrote down with no duration. These used to
// sit in the Round card beside the countdowns, which was fine with two of them and unreadable with
// ten; they are grouped by where they come from, because "my gear" and "something I wrote down" are
// looked for differently and only one of them has a × .
function lastingCard(ch) {
  const all = rules.activeModifiers(ch)
    .filter(m => m && m.active !== false && m.rounds == null);
  const fromItems = all.filter(rules.isItemModifier);
  const written = all.filter(m => !rules.isItemModifier(m));

  const row = m => `<div class="mod${rules.isItemModifier(m) ? " item" : ""}${
    rules.isGrantedModifier(m) ? " granted" : ""}${m.from ? " derived" : ""}">
    <span class="mod-n" title="${esc(m.from ? rules.derivationLabel(m) : "")}">${sign(m.amount)} ${esc(targetLabel(m.target))}</span>
    <span class="mod-w" title="${esc(m.from ? `${m.reason} — ${rules.derivationLabel(m)}` : m.reason)}">${esc(m.reason)}${
      m.from ? ` <em class="mod-d">${esc(rules.derivationLabel(m))}</em>` : ""}</span>
    ${rules.isItemModifier(m)
      ? `<span class="mod-r" title="Worn — it goes when the item does">${icon("gear")}</span><span class="x"></span>`
      // Granted by somebody else's seal: it is not in this sheet, so the × asks the server to end
      // the row rather than cutting something out of the player's own list.
      : rules.isGrantedModifier(m)
      ? `<span class="mod-r" title="Granted by another character's seal">${icon("dream")}</span>
         <button class="x" data-act="effect-end" data-id="${esc(m.grantedId)}"
           aria-label="Drop this">×</button>`
      : `<span class="mod-r" title="No duration — it does not expire">${icon("lasting")}</span>
         <button class="x" data-act="mod-del" data-id="${esc(m.id)}" aria-label="Remove">×</button>`}</div>`;

  return `<section class="card">
      <h3>${icon("lasting")} Lasting effects <span class="r">
        <button class="btn sm" data-act="mod-add" title="A named change, with a reason">Add effect</button></span></h3>
      ${all.length ? `
        ${fromItems.length ? `<div class="zone-h sm"><h4>From what you are wearing</h4></div>
          <div class="mods">${fromItems.map(row).join("")}</div>` : ""}
        ${written.length ? `<div class="zone-h sm"><h4>Written down</h4></div>
          <div class="mods">${written.map(row).join("")}</div>` : ""}
        <p class="hint">Anything with a duration lives in <b>Round</b> instead, where it counts down.
          A worn item's line has no × — it goes when the item comes off.</p>`
        : `<p class="hint">Nothing lasting. An item's effects appear here the moment it is in a slot,
          and an effect you add with no duration lands here rather than in the round tracker.</p>`}
    </section>`;
}

// Features by source, which is what CS-060 asks for and also how anyone actually looks for one: a
// player hunting Channel Divinity is thinking "my Cleric features", not scrolling one long list.
// A derived feature carries no × — it follows its class, and a delete that comes straight back on
// the next sync would read as a bug.
const FEATURE_GROUPS = { ancestry: "Ancestry", background: "Background", feat: "Feats", item: "Items" };

// The pips, and the one line that says where the count came from. A derived pool — "uses equal to
// your proficiency bonus" (CS-088) — is drawn exactly like a fixed one, because at the table it
// behaves identically; the difference is in the tooltip, where it belongs, and in the fact that it
// quietly grows at the next level instead of going stale.
function featurePips(ch, f) {
  const n = rules.featureUses(ch, f);
  if (!n) return "";
  const derived = rules.featureUsesLabel(f);
  const title = [
    rules.featureResetSays(f),
    derived ? `${n} right now — ${derived}` : "",
    rules.FEATURE_RESET_BY_ID[f.reset || ""]?.hint || "",
  ].filter(Boolean).join(" · ");
  // A Recharge 5–6 feature gets its die, because the die IS how it comes back — leaving it to be
  // cleared by hand would be the sheet refusing to do the one thing it can actually do here.
  const die = f.reset === "d6" && (f.used || 0) > 0
    ? `<button class="pip-roll" data-act="feat-recharge" data-id="${f.i}"
         title="${esc(`Roll a d6 — on ${f.rechargeOn || 5} or more it comes back whole`)}"
         aria-label="Roll the recharge for ${esc(f.name)}">${icon("hitDice")}</button>`
    : "";
  return `<span class="uses${derived ? " drv" : ""}" title="${esc(title)}">${
    Array.from({ length: Math.min(12, n) }, (_, k) =>
      `<button class="pip ${k < (f.used || 0) ? "used" : ""}" data-act="feat-use" data-id="${f.i}" data-i="${k}"
        aria-label="${esc(f.name)} use ${k + 1}"></button>`).join("")}<em>${n - (f.used || 0)}/${n}</em>${die}</span>`;
}

// Time the sheet cannot see passing (CS-096). Six items want "once per week", one wants "per
// session", one "per Cycle" — and a long rest is none of those, so the rest dialog must never give
// them back. The DM's own button does instead.
//
// The row only appears when the character HAS a feature waiting on one, so most sheets never see
// it. Each button says how many it would return, because a button that might do nothing is a
// button nobody trusts.
function timePassesRow(ch) {
  const rows = rules.TABLE_RESETS
    .map(r => ({ r, back: rules.timePasses(ch, r.id).features }))
    .filter(x => (ch.features || []).some(f => f && f.reset === x.r.id));
  if (!rows.length) return "";
  return `<div class="timepass">
    <span class="timepass-k" title="A rest is not a week. These come back when you say they do.">
      ${icon("timed")}Time passes</span>
    ${rows.map(({ r, back }) => `<button class="chip${back.length ? " on" : ""}"
      data-act="time-passes" data-id="${r.id}" ${back.length ? "" : "disabled"}
      title="${esc(back.length
        ? `Gives back: ${back.map(f => f.name).join(", ")}`
        : `Nothing is spent that ${r.says.toLowerCase().replace(/^comes back /, "comes back ")}`)}"
      >${esc(r.name)}${back.length ? ` <em>${back.length}</em>` : ""}</button>`).join("")}
  </div>`;
}

function featureList(ch) {
  const all = (ch.features || []).map((f, i) => ({ ...f, i })).filter(f => f && f.name);
  if (!all.length) return `<p class="hint">Nothing yet.</p>`;
  const groups = new Map();
  for (const f of all) {
    const key = f.source === "class" && f.className ? `class:${f.className}` : (f.source || "other");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  const label = key => key.startsWith("class:") ? key.slice(6)
    : FEATURE_GROUPS[key] || (key === "other" ? "Yours" : key[0].toUpperCase() + key.slice(1));

  // Classes first, in the order they sit on the sheet, then everything else.
  const order = [...groups.keys()].sort((a, b) =>
    (a.startsWith("class:") ? 0 : 1) - (b.startsWith("class:") ? 0 : 1) || label(a).localeCompare(label(b)));

  return order.map(key => `<div class="featgrp">
    <div class="zone-h sm"><h4>${esc(label(key))}</h4></div>
    <div class="abl">${groups.get(key).sort((a, b) => (a.level || 0) - (b.level || 0)).map(f => `
      <div class="ab3"><div class="ab3-h" data-act="feat-open" data-id="${f.i}">
          <span class="nm">${esc(f.name)}</span>
          ${f.level ? `<span class="tag">Lv ${f.level}</span>` : ""}
          ${f.dc ? `<span class="tag dc" title="This feature's own save DC. It is the item's number, not yours — nothing that raises your spell save DC moves it.">DC ${f.dc}</span>` : ""}
          ${featurePips(ch, f)}
          ${rules.isDerivedFeature(f) ? "" :
            `<button class="x" data-act="feat-del" data-id="${f.i}" aria-label="Remove ${esc(f.name)}">×</button>`}
        </div>
        <div class="ab3-b">${esc(f.text || "")}</div></div>`).join("")}</div></div>`).join("");
}

// One class on the sheet: its name, how many of the character's levels it holds, and the archetype
// it is following. The stepper is here rather than in the level-up flow because a multiclass split
// is the one number a player may want to correct long after the level that created it.
function classRow(entry, i, plan, total) {
  const p = (plan?.classes || []).find(x => x.className === entry.name);
  const subs = p?.subclassOptions || [];
  // The class's own word for the choice, and its own level for it — a Wizard is asked for an Arcane
  // Tradition at 2, whatever level the earliest tradition happens to grant something at.
  const asks = p?.subclassLabel && p.subclassLabel !== "Subclass" ? p.subclassLabel : "subclass";
  const at = p?.subclassAskedAt;
  return `<div class="clsrow">
    <span class="clsrow-n"><b>${esc(entry.name)}</b>
      ${entry.subclass ? `<em>${esc(entry.subclass)}</em>`
        : subs.length && at != null && (p?.level || 0) >= at
          ? `<button class="chip on" data-act="choice-open" data-id="subclass" data-cls="${esc(entry.name)}">Choose ${esc(/^[aeiou]/i.test(asks) ? "an" : "a")} ${esc(asks.toLowerCase())}</button>`
          : subs.length && at != null ? `<em class="mute">${esc(asks.toLowerCase())} at level ${at}</em>` : ""}
      ${p?.unknown ? `<span class="tag warn" title="No compendium entry — nothing can be derived for it">not in the compendium</span>` : ""}
    </span>
    <span class="step" title="How many of your ${total} levels are in ${esc(entry.name)}">
      <button data-act="class-level" data-id="${i}" data-d="-1" aria-label="One level less of ${esc(entry.name)}">–</button>
      <span>${entry.level}</span>
      <button data-act="class-level" data-id="${i}" data-d="1" aria-label="One level more of ${esc(entry.name)}">+</button></span>
    <button class="x" data-act="class-del" data-id="${i}" aria-label="Remove ${esc(entry.name)}">×</button>
  </div>`;
}

function characterPanel(ch) {
  const c = state.current;
  const lvl = pendingLevel();
  const unlocks = openUnlocks().filter(u => u !== lvl);
  const plan = state.classPlan;
  const classes = (ch.classes || []).filter(x => x && x.name);
  const assigned = classes.reduce((n, x) => n + (Number(x.level) || 0), 0);
  const choices = plan?.choices || [];

  return `${lvl ? `<section class="card hi lvlcard">
      <h3>${icon("levelUp")} Level ${lvl.target_level} is open</h3>
      <p>Your DM has cleared you for <b>level ${lvl.target_level}</b>. Taking it adds the features that
        come with it, asks only about what is actually yours to choose, and gives you one Honor and
        one Morality point to spend.</p>
      <button class="btn pri lvlup" data-act="level-up">${icon("levelUp")} Level up to ${lvl.target_level}</button>
      <p class="hint">Nothing changes until you confirm it, and the level stays at ${c.level} until you do.</p>
    </section>` : ""}

    ${choices.length ? `<section class="card">
      <h3>${icon("choice")} Still to choose</h3>
      <div class="chips">${choices.map(ct => `
        <button class="chip on" data-act="choice-open" data-id="${esc(ct.id)}" data-cls="${esc(ct.className)}">
          ${esc(ct.className)} ${ct.level} · ${esc(ct.label)}${ct.pick ? ` <em>pick ${ct.pick}</em>` : ""}</button>`).join("")}</div>
      <p class="hint">A choice your class offers and nobody has made yet. Picking one adds its feature
        below; a subclass also brings every one of its later features as you level, without asking again.</p>
    </section>` : ""}

    ${unlocks.length ? `<section class="card hi">
      <h3>Your DM has opened something</h3>
      <div class="chips">${unlocks.map(u => `<button class="chip on" data-act="unlock" data-id="${u.id}">
        ${u.kind === "asi" ? "Ability score improvement" : u.kind === "feat" ? "A feat" : esc(u.note || "A level")}</button>`).join("")}</div>
      <p class="hint">Each one is spent once. What you choose is recorded with it.</p>
    </section>` : ""}

    <section class="card">
      <h3>Identity <span class="r"><button class="btn sm" data-act="compendium" data-id="class">Compendium</button></span></h3>
      <div class="fields">
        <label>Name<input class="txt" data-act="field" data-id="name" value="${esc(c.name)}" maxlength="60"></label>
        <label>Hit dice<input class="txt" data-act="field" data-id="hitDice" value="${esc(ch.hitDice)}" maxlength="30" placeholder="e.g. 11d8"></label>
      </div>
      <div class="build">
        ${buildRow("Ancestry", ch.ancestry, "race")}
        ${buildRow("Background", ch.background, "background")}
      </div>
      <div class="clslist">
        <div class="zone-h sm"><h4>Classes</h4><span class="pbtag ${assigned === c.level ? "" : "hot"}"
          title="Your class levels have to add up to the level your DM granted">${assigned} of ${c.level}</span></div>
        ${classes.length
          ? classes.map((x, i) => classRow(x, i, plan, c.level)).join("")
          : `<p class="hint">No class yet. Take one from the compendium and everything it grants at
               level ${c.level} arrives with it.</p>`}
        <button class="btn sm" data-act="compendium" data-id="class">${classes.length ? "Add another class" : "Take a class"}</button>
        ${assigned !== c.level && isServant() && !classes.length
          // A seeded Servant has its level and no class ON PURPOSE (CS-115): taking the class pulls
          // in the whole SRD feature list, and two of the six are homebrew subclasses the SRD does
          // not have. So the red nag a player character would get is the wrong message here.
          ? `<p class="hint">A Servant arrives with its level and no class taken —
              ${esc(c.sheet?.servant?.line || "its note says what it is")}. Taking the class here
              brings in everything that class grants; leave it, and the sheet holds the numbers its
              note gave it.</p>`
        : assigned !== c.level ? `<p class="hint hot">${assigned > c.level
          ? `That is ${assigned - c.level} more than your DM granted.`
          : `${c.level - assigned} of your levels are not in a class yet.`} Only your DM can change
          the total — move levels between classes with the steppers.</p>` : ""}
      </div>
      ${plan?.multiclassCasters?.length ? `<p class="hint">You cast from
        <b>${esc(plan.multiclassCasters.join(" and "))}</b>. The 2014 multiclass slot table is its own
        progression, so your slots are left as you set them rather than taken from one class's column.</p>` : ""}
      ${ch.skillChoices?.from?.length ? `<p class="hint">Your class lets you pick
        <b>${ch.skillChoices.pick}</b> of: ${esc(ch.skillChoices.from.join(", "))} — mark them
        proficient in the Skills list on the left.</p>` : ""}
      <p class="hint">Picking one fills in what it brings — ability bonuses as named effects you can
        see and undo, traits and features in the list below, saving throws, and spell slots.
        Level ${c.level} is your DM's to set, and so are your Dream score and your Fate balance.</p>
    </section>

    <section class="card">
      <h3>${icon("character")} Portrait &amp; colour</h3>
      <div class="look">
        ${ch.portrait
          ? `<button class="face-p" data-act="portrait-art" title="See the whole plate"
              aria-label="See ${esc(c.name)}'s plate whole">${portraitHtml(ch, c.name, "lg")}</button>`
          : portraitHtml(ch, c.name, "lg")}
        <div class="look-do">
          <button class="btn sm" data-act="portrait">${ch.portrait ? "Change portrait" : "Choose a portrait"}</button>
          ${ch.portrait ? `<button class="btn sm warn" data-act="portrait-clear">Remove</button>` : ""}
          <div class="swatches">${ACCENTS.map(a => `
            <button class="sw ${ch.accent === a.id ? "on" : ""}" data-act="accent" data-id="${a.id}"
              style="--sw:${a.value}" title="${esc(a.name)}" aria-label="${esc(a.name)}"></button>`).join("")}
            <button class="sw none ${ch.accent ? "" : "on"}" data-act="accent" data-id=""
              title="Default brass" aria-label="Default">—</button>
          </div>
        </div>
      </div>
      <p class="hint">The colour follows you through the sheet. The portraits are the party's own
        plates — pick the one that is yours, then click it at the head of the sheet to see the
        painting whole.</p>
    </section>

    ${lastingCard(ch)}

    ${corruptionCard(ch)}

    <section class="card">
      <h3>${icon("effect")} Features &amp; traits <span class="r"><button class="btn sm" data-act="feat-add">Add</button></span></h3>
      ${featureList(ch)}
      ${timePassesRow(ch)}
      <p class="hint">A feature with a class beside it is derived from that class and follows it — it
        arrives with the level that grants it and goes if the level is taken back, so there is
        nothing to remove by hand. What you have spent of a pool is yours and survives both.</p>
    </section>

    <section class="card">
      <h3>Notes</h3>
      <textarea class="txt ta" data-act="field" data-id="notes" rows="6"
        placeholder="Prepared spells, inventory, whatever you need to hand">${esc(ch.notes)}</textarea>
    </section>

    <section class="card">
      <h3>History <span class="r"><button class="btn sm" data-act="history">Open</button></span></h3>
      <p class="hint">Every level, Dream event, Fate use and unlock, with who did it and when.</p>
    </section>`;
}

// ── Corruption, in two places ───────────────────────────────────────────
// The rail gets the SCORE and nothing else (Juan, 2026-11-03 — the full ladder was eating the side
// bar). Mid-fight the only Corruption question is "what is it now", and one more point is one
// click; everything you read rather than nudge lives on the Character tab, where there is room for
// it, reached by the same `lastlink` idiom the Round card already uses for lasting effects.
function corruptionRail(ch) {
  const score = rules.corruptionScore(ch);
  const n = rules.CORRUPTION_NATURE_BY_ID[rules.corruptionNature(ch)];
  const due = rules.corruptionNatureDue(ch);
  return `<section class="card corr${score ? " on" : ""}">
      <h3>${icon("corruption")} Corruption <span class="r">
        <button class="btn sm" data-act="corruption"
          title="${esc(`${score} of ${rules.CORRUPTION_MAX}${n ? ` · ${n.name}` : ""} — click to change it`)}">
          <b class="corr-n">${score}</b>${n ? ` ${n.mark}` : ""}</button></span></h3>
      ${due ? `<p class="hint hot">Choose a Nature.</p>` : ""}
    </section>`;
}

// The whole of it, on the Character tab. What is IN FORCE is listed rather than the ladder: at
// Corruption 6 a player needs the six things that are true of them now, not a ten-row table to read
// across. A row carries its Nature's rider only once a Nature is chosen, which is the ruleset's own
// rule — rows 1–4 are foreshadowing until then.
function corruptionCard(ch) {
  const score = rules.corruptionScore(ch);
  const nature = rules.corruptionNature(ch);
  const n = nature ? rules.CORRUPTION_NATURE_BY_ID[nature] : null;
  const due = rules.corruptionNatureDue(ch);
  const inForce = rules.corruptionInForce(ch);

  return `<section class="card corr${score ? " on" : ""}">
      <h3>${icon("corruption")} Corruption <span class="r">
        <button class="btn sm" data-act="corruption">${score ? "Change" : "Record some"}</button></span></h3>
      ${score ? `
        <div class="corr-h">
          <span class="chip on"><b class="corr-n">${score}</b>/${rules.CORRUPTION_MAX}</span>
          ${n ? `<span class="chip on">${n.mark} ${esc(n.name)}</span>` : ""}
          ${ch.corruptionVile ? `<span class="chip">${esc(ch.corruptionVile)}</span>` : ""}
          <span class="chip" title="[(Good − Evil) + (Order − Chaos)] ÷ 2, rounded down — your own score does not feed it">
            ${sign(rules.corruptionSaveBonus(ch))} save</span>
        </div>
        ${due ? `<p class="hint hot">Score ${rules.CORRUPTION_NATURE_AT} — your soul is dissolving toward
          something. <b>Choose a Nature</b>, and it cannot be changed without a soul-cleansing ritual.</p>` : ""}
        <div class="corr-l">${inForce.map(t => `
          <div class="corr-r"><b>${t.score}</b><span>${esc(t.shared)}${
            t.nature ? ` <em>${esc(t.natureName)}:</em> ${esc(t.nature)}` : ""}</span></div>`).join("")}</div>
        <p class="hint">Everything at or below your score is in force at once.
          ${n ? `The ${esc(n.name)} line on each row is yours because of the Nature you chose.`
            : `Choose a Nature and each row gains its own consequence as well.`}</p>`
        : `<p class="hint">None. It rises from Forbidden Spells, cursed weapons, Pure Vile Coins and
           what they cost — and it is not Honor or Morality, which is why it has its own score.</p>`}
    </section>`;
}

// What a bundle is holding, for the one dense row that is its handle. It COUNTS rather than lists:
// a name, three groups and a clock already fill that row, and "+3 damage · resistant to slashing ·
// resistant to piercing · …" would wrap three lines deep. The full reading of every row is directly
// underneath, in the lists the rows actually live in.
function bundleHolds(b) {
  const parts = [];
  if (b.modifiers.length) parts.push(`${b.modifiers.length} bonus${b.modifiers.length === 1 ? "" : "es"}`);
  if (b.defences.length) parts.push(`${b.defences.length} resist`);
  if (b.advantage.length) parts.push(`${b.advantage.length} adv`);
  return parts.join(" · ");
}

// ── right: the campaign's own tracks ────────────────────────────────────
function renderRight() {
  const ch = derived();
  const c = state.current;
  const de = rules.dreamExhaustion(ch.dreamExhaustion);
  const unhealed = ch.injuries.filter(i => i && !i.healed).length;
  // The Round card is about THIS ROUND, so it holds only what runs out. A worn item's +1 and a
  // permanent ability bump are simply true of you; they belong with the character, not beside a
  // countdown — and once a party is six items deep this rail would otherwise be unreadable.
  const all = rules.activeModifiers(ch).filter(m => m && m.active !== false);
  const active = all.filter(m => m.rounds != null);
  const lasting = all.length - active.length;
  // A borrowed resistance runs on this clock too, so it belongs in the one place that answers
  // "what runs out this round" — Absorb Elements is not a different kind of thing from Bless.
  const timedDefences = rules.defenceList(ch).filter(r => r.rounds != null);

  const step = (act, ic, label, value, max, title) => `
    <span class="trk" title="${esc(title)}"><i>${icon(ic)}${label}</i>
      <span class="step"><button data-act="${act}" data-d="-1" aria-label="Lower ${label}">–</button>
        <span>${value}${max ? `<em>/${max}</em>` : ""}</span>
        <button data-act="${act}" data-d="1" aria-label="Raise ${label}">+</button></span></span>`;

  // Order is Juan's: Round, Rest, Wounds, Exhaustion, Honor — then Fate, which is rare enough that
  // it does not deserve the top of the rail or a control you can nudge by accident.
  $("right").innerHTML = `
    <section class="card">
      <h3>${icon("round")} Round ${ch.round} <span class="r">
        <button class="btn sm" data-act="bundle-open"
          title="Several effects under one name — a Rage, a Grimm's gift. Applied and ended in one press">Bundle</button>
        <button class="btn sm" data-act="mod-add" title="A named change, with a reason">Add effect</button></span></h3>
      <div class="rounds">
        <button class="btn pri" data-act="next-round">Next round</button>
        <button class="btn sm" data-act="end-combat">End combat</button>
      </div>
      ${(() => {
        // What is standing right now as ONE thing (CS-112). Every row of it is also in the lists
        // below — this block is not a second copy, it is the handle: the one × that takes back all
        // six rows of a Rage, instead of six × in three places.
        const live = rules.liveBundles(ch);
        if (!live.length) return "";
        return `<div class="zone-h sm"><h4>${icon("lasting")} Bundles</h4></div>
          <div class="mods">${live.map(b => `
            <div class="mod bundle">
              <span class="mod-n">${esc(b.name)}</span>
              <span class="mod-w" title="${esc(bundleHolds(b))}">${esc(bundleHolds(b))}</span>
              ${b.rounds == null ? `<span class="mod-r">${icon("lasting")}</span>`
                : `<span class="mod-r">${icon("timed")}${b.rounds}r</span>`}
              <button class="x" data-act="bundle-end" data-id="${esc(b.group)}"
                title="End all ${b.count} of them" aria-label="End the whole bundle">×</button></div>`).join("")}
          </div>`;
      })()}
      ${(() => {
        // Offered, not applied: a heal is a choice about WHEN and temporary hit points are a choice
        // about WHETHER, because they replace rather than stack. Nothing about this character is
        // different until the button is pressed — and pressing it is this client writing its own
        // sheet, which is the only way hit points can be written without racing the autosave.
        const pend = rules.pendingGrants(ch);
        if (!pend.length) return "";
        return `<div class="zone-h sm"><h4>${icon("heal")} Offered to you</h4></div>
          <div class="mods">${pend.map(g => `
            <div class="mod offer">
              <span class="mod-n">${esc(g.payload?.dice || "")}</span>
              <span class="mod-w" title="${esc(`${g.label}${g.player ? ` — ${g.player}` : ""}`)}">${
                esc(g.kind === "heal" ? "healing" : "temporary HP")} · ${esc(g.label)}</span>
              <button class="btn sm pri" data-act="effect-apply" data-id="${g.id}"
                title="${esc(g.kind === "heal" ? "Roll it and take the hit points"
                  : "Roll it — temporary HP replaces what you have if it is higher")}">Take it</button>
              <button class="x" data-act="effect-end" data-id="${g.id}" aria-label="Decline">×</button>
            </div>`).join("")}
          </div>`;
      })()}
      ${(() => {
        // Advantage is not a number, so it is in none of the modifier lists — and a buff nobody can
        // see is a buff nobody trusts. It gets its own rows, which say what they are pointed at and
        // carry the same × as everything else granted.
        // Disadvantage is the same row with the sign flipped: it is what a CONDITION the DM applied
        // from the initiative board puts on you, and it is pointed at the same targets. One block,
        // because at the table you are asking one question — what is on my dice.
        //
        // The player's OWN advantage leads, because it is the one they put there (CS-112) — a Rage,
        // a Grimm's gift. Before it existed this block could only ever show what somebody ELSE had
        // done to you, which made half of a Rage unrecordable. It ends through `mod-del` like any
        // other row of their own, not through `effect-end`, which answers to a server row.
        const adv = [...rules.ownAdvantage(ch).map(a => ({ ...a, up: true, own: true })),
                     ...rules.grantedAdvantage(ch).map(a => ({ ...a, up: true })),
                     ...rules.grantedDisadvantage(ch).map(a => ({ ...a, up: false }))];
        if (!adv.length) return "";
        return `<div class="zone-h sm"><h4>${icon("dice")} On your dice</h4></div>
          <div class="mods">${adv.map(a => `
            <div class="mod${a.own ? "" : " granted"}${a.up ? "" : " bad"}">
              <span class="mod-n">${a.up ? "adv" : "dis"}</span>
              <span class="mod-w" title="${esc(a.why)}">${esc(targetLabel(a.target))}${
                a.why ? ` — ${esc(a.why)}` : ""}</span>
              ${a.rounds == null ? `<span class="mod-r">${icon("lasting")}</span>`
                : `<span class="mod-r">${icon("timed")}${a.rounds}r</span>`}
              ${a.own
                ? `<button class="x" data-act="mod-del" data-id="${esc(a.modifierId)}"
                     aria-label="Remove">×</button>`
                : `<button class="x" data-act="effect-end" data-id="${esc(a.grantedId)}"
                     aria-label="Drop this">×</button>`}</div>`).join("")}
          </div>`;
      })()}
      ${state.out.length ? `<div class="zone-h sm"><h4>${icon("concentration")} What you have out</h4></div>
        <div class="mods">${state.out.map(o => `
          <div class="mod out">
            <span class="mod-n">${esc(o.label)}</span>
            <span class="mod-w" title="${esc(o.onWhom)}">on ${esc(o.onWhom)}</span>
            <button class="x" data-act="conc-end" data-id="${esc(o.group)}"
              title="Concentration broke — end it everywhere" aria-label="End it everywhere">×</button></div>`).join("")}
        </div>` : ""}
      ${active.length || timedDefences.length ? `<div class="mods">` + active.map(m => `
        <div class="mod${m.from ? " derived" : ""}${rules.isGrantedModifier(m) ? " granted" : ""}">
          <span class="mod-n" title="${esc(m.from ? rules.derivationLabel(m) : "")}">${sign(m.amount)} ${esc(targetLabel(m.target))}</span>
          <span class="mod-w" title="${esc(m.from ? `${m.reason} — ${rules.derivationLabel(m)}` : m.reason)}">${esc(m.reason)}</span>
          <span class="mod-r">${icon("timed")}${m.rounds}r</span>
          ${rules.isGrantedModifier(m)
            ? `<button class="x" data-act="effect-end" data-id="${esc(m.grantedId)}" aria-label="Drop this">×</button>`
            : `<button class="x" data-act="mod-del" data-id="${esc(m.id)}" aria-label="Remove">×</button>`}</div>`).join("")
        + timedDefences.map(r => `
        <div class="mod dfn-mod ${r.standing}">
          <span class="mod-n">${icon(r.standing)} ${esc(r.name)}</span>
          <span class="mod-w" title="${esc(r.why || rules.STANDING_BY_ID[r.standing].name)}">${
            esc(r.why || rules.STANDING_BY_ID[r.standing].name.toLowerCase())}</span>
          <span class="mod-r">${icon("timed")}${r.rounds}r</span>
          <button class="x" data-act="def-del" data-id="${esc(r.id)}" aria-label="Remove">×</button></div>`).join("")
        + `</div>`
        : `<p class="hint">Nothing running. A timed effect counts down when you confirm a round.</p>`}
      ${lasting ? `<button class="lastlink" data-act="tab" data-id="character"
        title="They do not expire, so they do not belong beside a countdown">
        ${icon("lasting")}${lasting} lasting effect${lasting === 1 ? "" : "s"} — on the Character tab</button>` : ""}
    </section>

    <section class="card">
      <h3>${icon("rest")} Rest</h3>
      <div class="rests">
        <button class="btn" data-act="rest" data-id="short">Short</button>
        <button class="btn" data-act="rest" data-id="long">Long</button>
        ${isServant() ? "" : `<button class="btn" data-act="rest" data-id="haven" title="Two consecutive Safe Haven long rests clear every Wound">Safe Haven</button>`}
      </div>
      ${ch.safeHavenRests && !isServant() ? `<p class="hint">${ch.safeHavenRests} consecutive Safe Haven rest${ch.safeHavenRests > 1 ? "s" : ""}
        — ${ch.safeHavenRests >= 2 ? "Wounds cleared" : "one more clears your Wounds"}.</p>` : ""}
    </section>

    ${isServant() ? servantRail(c) : `<section class="card">
      <h3>${icon("wounds")} Wounds &amp; Injuries</h3>
      <div class="trks">
        ${step("wounds", "wounds", "Wounds", ch.wounds, "", "Each Wound adds +1 to your death save and concentration DCs")}
      </div>
      ${ch.wounds >= rules.INJURY_AT_WOUNDS ? `<p class="hint hot">
        Six Wounds — an Injury is due. <button class="btn sm warn" data-act="injury-add">Record it</button></p>` : ""}
      ${ch.injuries.length ? `<div class="chips">` + ch.injuries.map((inj, i) => `
        <button class="chip ${inj.healed ? "dim" : "on"}" data-act="injury" data-id="${i}"
          title="${inj.healed ? "Healed" : "Unhealed — still raising both DCs"}">${icon("injuries")} ${esc(inj.name)}</button>`).join("") + `</div>`
        : `<p class="hint">None recorded.</p>`}
      ${unhealed ? `<p class="hint">${unhealed} unhealed · death save DC <b>${rules.deathSaveDC(ch.wounds, unhealed)}</b></p>` : ""}
    </section>

    <section class="card">
      <h3>${icon("exhaustion")} Exhaustion</h3>
      <div class="trks">
        ${step("exh", "exhaustion", "Physical", ch.exhaustion, 6, "Standard 5e Exhaustion")}
        ${step("dexh", "dreamExhaustion", "Dream", de.level, rules.DREAM_EXHAUSTION_MAX, de.name)}
      </div>
      ${de.level ? `<p class="hint dreamy"><b>${esc(de.name)}</b> · ${de.penalty} to <b>every d20 test,
        awake or dreaming</b>${de.noInspiration ? " · no inspiration" : ""}${
        de.dreamSaveDisadvantage ? " · disadvantage on Dream saves" : ""}${
        de.noDreamModifier ? " · no Dream modifier" : ""}</p>` : ""}
      ${de.hollowingSave ? `<p class="hint hot">Cognitive Collapse — every loss of consciousness is a
        DC ${rules.HOLLOWING_SAVE_DC} Cognitive Saving Throw against being Hollowed.
        ${ch.hollowingFractures || 0} of ${rules.HOLLOWING_FRACTURES_TO_HOLLOW} Fractures.</p>` : ""}
      ${ch.exhaustion >= 6 ? `<p class="hint hot">Six levels of physical Exhaustion.</p>` : ""}
    </section>

    <section class="card">
      <h3>${icon("honor")} Honor &amp; Morality</h3>
      <div class="axes">
        ${axisRow("Honor", ch.honor, "order", "chaos", c.unspent?.honor)}
        ${axisRow("Morality", ch.morality, "good", "evil", c.unspent?.morality)}
      </div>
      <p class="hint">A check aligned with the higher side gets the difference as a bonus, the lower side
        gets it as a penalty, and a tie is nothing.</p>
    </section>

    ${corruptionRail(ch)}

    ${inspirationCard(ch)}

    <section class="card fate">
      <h3>${icon("fate")} Fate <span class="r"><b class="fate-n">${c.fate}</b></span></h3>
      <button class="btn sm" data-act="emphasis" ${c.fate > 0 ? "" : "disabled"}>Roll with Emphasis</button>
      <p class="hint">Two d20, keep the face <b>farthest from 10</b>. Your DM grants these and
        nothing gives them back.</p>
    </section>`}`;
}

// ── The rail a Servant gets instead (CS-115) ────────────────────────────
// Wounds, both Exhaustion tracks, Honor & Morality, Corruption, Inspiration and Fate are a PLAYER
// CHARACTER's campaign tracks, and a soul has none of them — Gate of Caelum says a Servant "answers
// the call at zero on anything that accumulates or counts down" (Gate of Caelum.md:109). So they
// are not shown empty; they are not shown. What a Servant DOES carry is whose it is and how far it
// may grow, which is this card.
function servantRail(c) {
  const me = (state.list || []).find(x => x.id === c.id);
  const commander = (state.list || []).find(x => x.id === me?.ownerCharacterId);
  // What the seeding read off the soul's own note (statblock.js `servantSeed`). `classLevel` is the
  // whole question: an Adventurer Soul has one and its CR follows from it; a Legendary Summon has
  // none, so its CR is the one its note states (Juan, 2026-12-01: "Silence — numbers typed").
  const sv = c.sheet?.servant || {};
  const classed = sv.classLevel != null;
  const cr = classed ? rules.adventurerCr(c.level) : (Number(sv.cr) || rules.adventurerCr(c.level));
  const cap = commander ? rules.maxServantCr(commander.level) : null;
  // The commander's own stepper (CS-116, Juan 2026-12-01: "Yes, up to the cap"). Only an Adventurer
  // Soul with a commander gets one — a Legendary Summon's CR does not follow from its level, so its
  // level stays the DM's. Up stops at the last level inside the cap; down never stops above 1, so a
  // soul stranded over the cap can always be walked back under it. The server holds the same rules.
  const top = commander && classed ? rules.servantLevelCap(commander.level) : 0;
  const stepper = top ? `<div class="servant-level">
        <button class="btn sm" data-act="servant-level" data-dir="down" ${c.level > 1 ? "" : "disabled"}
          title="Lower to level ${c.level - 1}">−</button>
        <span>Level <b>${c.level}</b></span>
        <button class="btn sm" data-act="servant-level" data-dir="up" ${c.level < top ? "" : "disabled"}
          title="${c.level < top ? `Raise to level ${c.level + 1} — CR ${rules.adventurerCr(c.level + 1)}`
            : `Level ${top} is as high as ${esc(commander.name)}'s cap allows`}">+</button>
      </div>
      <p class="hint">Raise it when you spend the Soul Shards at a long rest. Only the level moves —
        maximum HP, features and attacks are typed, so bring those up by hand.</p>` : "";
  return `<section class="card servant">
      <h3>${icon("grimm")} A Servant</h3>
      ${sv.line ? `<p class="servant-line">${esc(sv.line)}</p>` : ""}
      <p class="hint">${commander
        ? `Answers to <b>${esc(commander.name)}</b>`
        : "Answers to nobody yet"} through the Gate.</p>
      <ul class="why">
        <li><span>${classed ? "Class level" : "Level (no class)"}</span><b>${c.level}</b></li>
        <li><span>${classed ? "CR, from level" : "CR, from its note"}</span><b>${cr ?? "—"}</b></li>
        ${cap != null ? `<li><span>Max Servant CR</span><b>${cap}</b></li>` : ""}
      </ul>
      ${cap != null && cr != null ? `<p class="hint${cr > cap ? " hot" : ""}">${cr > cap
          // ABOVE is its own state, not a louder "at": the Companion flags a soul past the cap with a
          // red mark, and a commander who loses a level, or a soul recruited with Arise's boost, can
          // put one there. Saying "at the cap" over a CR 15 soul with a cap of 3 — which is what this
          // card said, the first time it was looked at — tells the player the wrong thing entirely.
          ? `<b>${cr - cap} CR above the cap.</b> It cannot be upgraded, and a soul this far past
              ${esc(commander.name)}'s Max Servant CR is one your DM should hear about.`
          : cr === cap
          ? `<b>At the cap.</b> It cannot be upgraded with Soul Shards until ${esc(commander.name)} levels.`
          : `${cap - cr} CR of room below the cap — Soul Shards spent at a long rest can raise it.`}</p>` : ""}
      ${stepper}
      <p class="hint">${classed
        ? "CR comes from its level on the <b>Adventurer's CR Table</b>; the cap is your commander's level + proficiency bonus, and you can raise it no further than that. Soul Shards are not counted here."
        : "A soul with no class levels moves along its own tier ladder, so its CR is the one its note states, and its level is your DM's to change. The cap is your commander's level + proficiency bonus."}</p>
      <p class="hint">Seeded from its note: scores, AC, maximum HP, speed and hit dice. Its saves,
        skills, senses, traits and actions are in <b>Notes</b> — the note states them as prose, and
        they are yours to move across.</p>
      <p class="hint">Summoning, the Elite, Limbo and its hit points <b>on the field</b> are the
        <a href="../grimms/">Companion</a>'s. This sheet is the soul; the Companion is the summoning.</p>
    </section>`;
}

// One line of the builder: what is chosen, and the way to change it. The compendium opens on the
// right kind so nobody has to find "Ancestries" from a list of six.
function buildRow(label, value, kind) {
  return `<div class="buildrow">
    <i>${label}</i>
    <b class="${value ? "" : "none"}">${esc(value || "not chosen")}</b>
    <button class="btn sm" data-act="compendium" data-id="${kind}">${value ? "Change" : "Choose"}</button>
  </div>`;
}

function axisRow(label, axes, a, b, unspent) {
  const [ka, kb] = [a, b];
  const total = Number(axes?.[ka] || 0) + Number(axes?.[kb] || 0);
  const mod = rules.axisModifier(axes, ka);
  return `<div class="axis">
    <div class="axis-h"><b>${label}</b><span>${total}</span>
      ${unspent ? `<button class="btn sm pri" data-act="allocate-open" title="${unspent} to allocate">+${unspent}</button>` : ""}</div>
    <div class="axis-b">
      <button class="side ${mod > 0 ? "up" : mod < 0 ? "dn" : ""}" data-act="roll-axis" data-id="${ka}"
        title="Roll a ${esc(ka)}-aligned check">${cap(ka)} ${axes?.[ka] || 0} <em>${sign(mod)}</em></button>
      <button class="side ${mod < 0 ? "up" : mod > 0 ? "dn" : ""}" data-act="roll-axis" data-id="${kb}"
        title="Roll a ${esc(kb)}-aligned check">${cap(kb)} ${axes?.[kb] || 0} <em>${sign(-mod)}</em></button>
    </div></div>`;
}

const cap = s => s[0].toUpperCase() + s.slice(1);

// `targetLabel`, `MOD_TARGET_LABEL` and `MOD_TARGETS` moved to `targets.js` — see the re-export at
// the top of this file.
