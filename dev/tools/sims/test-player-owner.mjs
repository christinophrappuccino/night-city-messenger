// Sim: an Assistant GM's character is a player character (Discord 2026-12-18: "if I give someone
// an assistant GM role, their characters disappear from contacts... a lot of my assistants are
// still players").
//   Foundry's `actor.hasPlayerOwner` skips every GM, and an Assistant GM tests as OWNER of every
//   actor, so their character read as an NPC everywhere. The ONE test is now `isPlayerCharacter`
//   (helpers.js): Foundry's answer, plus an Assistant GM's ASSIGNED character. The users who play an
//   actor come from `playerOwnersOf`. An actor an Assistant GM only created stays an NPC, unless the GM marks it as
//   theirs in Admin → Tools → Assistant GM Characters (setting `assistantCharacters`, { actorId: userId }).
//   • the Tools picker (the real handler body): one / two Assistant GMs, keep / move / clear marks
//   • the helpers answer right for player / Assistant GM / full GM / created-only actors
//   • getPlayerCharacters lists the Assistant GM's character (the contacts / share / broadcast list)
//   • source guards: no direct `.hasPlayerOwner` read and no `!u.isGM && x.testUserPermission(u, 'OWNER')`
//     owner lookup outside helpers.js
//   node dev/tools/sims/test-player-owner.mjs
import { readFileSync, readdirSync, statSync } from 'fs';
import { pathToFileURL, fileURLToPath } from 'url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '');
const read = (p) => readFileSync(`${ROOT}/${p}`, 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (cond, name) => { cond ? pass++ : (fail++, console.error('FAIL:', name)); };

const MOD = 'night-city-messenger';
const users = [];
const mkActor = (id, name, ownership = {}, type = 'character') => ({
  id, name, type, img: `${id}.webp`, ownership,
  // Foundry v12: a GM (Assistant included) is OWNER of everything; hasPlayerOwner counts non-GMs only
  testUserPermission: (u, level) => level === 'OWNER' && (u.isGM || ownership[u.id] >= 3),
  get hasPlayerOwner() { return users.some((u) => !u.isGM && this.testUserPermission(u, 'OWNER')); },
  getFlag: () => undefined,
});
const vee = mkActor('vee', 'V', { u1: 3 });
const kit = mkActor('kit', 'Kit', { asst: 3 });          // the Assistant GM's own character (assigned)
const thug = mkActor('thug', 'Thug', { asst: 3 });       // an NPC the Assistant GM built
const gmPet = mkActor('pet', 'GM Test Char', { gm: 3 }); // the full GM's assigned test character
const alt = mkActor('alt', 'Kit (alt)', { asst: 3 });     // a second character the Assistant GM plays
const mook = mkActor('mook', 'Ganger', { asst2: 3 }, 'mook');
const van = mkActor('van', 'Van', { asst: 3 }, 'container');
const actors = [vee, kit, thug, gmPet, alt, mook, van];
users.push(
  { id: 'gm', role: 4, isGM: true, name: 'GM', character: gmPet },
  { id: 'asst', role: 3, isGM: true, name: 'Washu', character: kit },
  { id: 'u1', role: 1, isGM: false, name: 'Ann', character: vee },
);
const store = { hiddenCharacters: [], assistantCharacters: {} };
const toasts = [];
globalThis.game = {
  user: users[0], users,
  actors: Object.assign([...actors], { contents: actors, get: (id) => actors.find((a) => a.id === id) }),
  settings: {
    get: (m, k) => { if (m === MOD && k in store) return store[k]; throw new Error(`unregistered ${k}`); },
    set: async (m, k, v) => { store[k] = v; return v; },
  },
};
globalThis.ui = { notifications: { info: (m) => toasts.push(m), warn: (m) => toasts.push(m), error: (m) => toasts.push(m) } };
globalThis.foundry = { utils: { randomID: () => 'x' }, applications: { api: {} } };
globalThis.Hooks = { on() {}, once() {}, off() {}, call() {}, callAll() {} };
globalThis.CONST = { USER_ROLES: { NONE: 0, PLAYER: 1, TRUSTED: 2, ASSISTANT: 3, GAMEMASTER: 4 } };

const H = await import(pathToFileURL(`${ROOT}/scripts/utils/helpers.js`).href);

// ═══ 1. the helpers ═══
ok(H.isAssistantGM(users[1]) && !H.isAssistantGM(users[0]) && !H.isAssistantGM(users[2]) && !H.isAssistantGM({ isGM: true }) && !H.isAssistantGM(null),
  'isAssistantGM: role 3 only (a mock GM with no role is not one)');
ok(H.isPlayerCharacter(kit), "an Assistant GM's assigned character is a player character");
ok(!kit.hasPlayerOwner, "(the bug: Foundry's hasPlayerOwner says no for it)");
ok(H.isPlayerCharacter(vee), "a player's character still is");
ok(!H.isPlayerCharacter(thug), 'an actor the Assistant GM only created stays an NPC');
ok(!H.isPlayerCharacter(gmPet), "the full GM's assigned character stays an NPC");
ok(!H.isPlayerCharacter(null) && !H.isPlayerCharacter(undefined), 'no actor → false, no throw');
ok(H.playerOwnersOf(kit).map((u) => u.id).join() === 'asst', 'playerOwnersOf: the Assistant GM plays their character');
ok(H.playerOwnersOf(vee).map((u) => u.id).join() === 'u1', 'playerOwnersOf: the player, never a GM (who tests owner of everything)');
ok(H.playerOwnersOf(thug).length === 0 && H.playerOwnersOf(gmPet).length === 0 && H.playerOwnersOf(null).length === 0, 'playerOwnersOf: none for NPCs / no actor');

// ═══ 2. the one character list ═══
const pcs = H.getPlayerCharacters();
const ids = pcs.map((p) => p.actorId);
ok(ids.includes('kit') && ids.includes('vee'), `getPlayerCharacters lists the Assistant GM's character (got ${ids.join(', ')})`);
ok(!ids.includes('thug') && !ids.includes('pet'), 'getPlayerCharacters leaves out NPCs and the full GM\'s character');
const kitRow = pcs.find((p) => p.actorId === 'kit');
ok(kitRow?.playerName === 'Washu' && kitRow?.assigned === true, 'the row names the Assistant GM as the player');

// ═══ 3. extra characters the GM marked (Admin → Tools → Assistant GM Characters) ═══
ok(!H.isPlayerCharacter(alt), 'an unmarked second character of an Assistant GM is still an NPC');
store.assistantCharacters = { alt: 'asst', gone: 'asst', thug: 'u1' };
ok(H.isPlayerCharacter(alt) && H.playerOwnersOf(alt).map((u) => u.id).join() === 'asst', 'a marked character counts, played by that Assistant GM');
ok(!H.isPlayerCharacter(thug), 'a mark pointing at a user who is not an Assistant GM counts for nothing');
const pcs2 = H.getPlayerCharacters();
ok(pcs2.some((p) => p.actorId === 'alt' && p.playerName === 'Washu' && !p.assigned), 'getPlayerCharacters lists the marked character under the Assistant GM');
ok(pcs2.filter((p) => p.actorId === 'kit').length === 1 && !pcs2.some((p) => p.actorId === 'gone'), 'no duplicates; a deleted actor in the map is skipped');
store.assistantCharacters = { van: 'asst' };
ok(!H.getPlayerCharacters().some((p) => p.actorId === 'van'), 'a marked container is not listed as a character (person actors only)');
delete store.assistantCharacters;
ok(Object.keys(H.assistantCharacterMap()).length === 0 && !H.isPlayerCharacter(alt), 'setting not registered yet → no marks, no throw');
store.assistantCharacters = {};

// the real Tools handler, its body read from the source
const { ncmNotify } = await import(pathToFileURL(`${ROOT}/scripts/utils/notify.js`).href);
const tools = read('scripts/ui/AdminPanel/tabs/ToolsTab.js');
const body = tools.slice(tools.indexOf('async onManageAssistantCharacters()'), tools.indexOf('  /**\n   * Pick the actors to leave out of every character list'));
ok(body.length > 200, 'ToolsTab has onManageAssistantCharacters');
const AsyncFunction = (async () => {}).constructor;
const handler = new AsyncFunction('isAssistantGM', 'assistantCharacterMap', 'showNamePicker', 'isPersonActor', 'playerOwnersOf', 'MODULE_ID', 'game', 'ncmNotify', body.slice(body.indexOf('{') + 1, body.lastIndexOf('}')));
game.users.get = (id) => users.find((u) => u.id === id);
const run = async (...answers) => {
  const opened = [];
  await handler.call({ render() {} }, H.isAssistantGM, H.assistantCharacterMap, async (o) => { opened.push(o); return answers.shift() ?? null; }, H.isPersonActor, H.playerOwnersOf, MOD, game, ncmNotify);
  return opened;
};
let o = await run(null);
ok(o.length === 1 && o[0].multi && o[0].entries.length, 'one Assistant GM → straight to their character list');
const listIds = o[0].entries.map((e) => e.id);
ok(listIds.includes("alt") && listIds.includes("thug") && listIds.includes("mook"), 'lists the actors no player owns');
ok(!listIds.includes("vee") && !listIds.includes("kit") && !listIds.includes("van"), "leaves out a player's character, the assigned one (it always counts) and non-person actors");
ok(/Kit, assigned to Washu/.test(o[0].hint), 'the hint says the assigned character always counts');
ok(Object.keys(store.assistantCharacters).length === 0, 'dismissing saves nothing');
await run([{ id: 'alt' }]);
ok(store.assistantCharacters.alt === 'asst' && H.isPlayerCharacter(alt), 'Save marks the ticked character');
o = await run(null);
ok([...(o[0].preselected || [])].includes('alt'), 'reopening shows it ticked');
await run([]);
ok(!('alt' in store.assistantCharacters) && !H.isPlayerCharacter(alt), 'unticking everything clears that user\'s marks');

const asst2 = { id: 'asst2', role: 3, isGM: true, name: 'Rook', character: null };
users.push(asst2);
store.assistantCharacters = { mook: 'asst2', gone: 'asst2' };
o = await run({ id: 'asst' }, [{ id: 'alt' }]);
ok(o.length === 2 && !o[0].multi && o[0].entries.map((e) => e.id).join() === 'asst,asst2', 'two Assistant GMs → pick whose characters first');
ok(store.assistantCharacters.alt === 'asst' && store.assistantCharacters.mook === 'asst2', "saving one user's list keeps the other's");
ok(!('gone' in store.assistantCharacters), 'a deleted actor drops out on save');
ok(/played by Rook/.test(o[1].entries.find((e) => e.id === 'mook')?.sub || ''), "another Assistant GM's character says whose it is");
await run({ id: 'asst' }, [{ id: 'alt' }, { id: 'mook' }]);
ok(store.assistantCharacters.mook === 'asst', 'ticking it moves it to this user');
users.splice(users.indexOf(asst2), 1);

const savedUsers = users.splice(1, 1);
toasts.length = 0;
o = await run();
ok(o.length === 0 && toasts.some((t) => /No user has the Assistant GM role/.test(t)), 'no Assistant GM → a toast, no picker');
users.splice(1, 0, ...savedUsers);
store.assistantCharacters = {};

const tpl = read('templates/admin-panel/tab-tools.hbs');
ok(/data-action="manageAssistantCharacters"/.test(tpl) && /manageAssistantCharacters: AdminPanelApp\._onManageAssistantCharacters/.test(read('scripts/ui/AdminPanel/AdminPanelApp.js')), 'the Tools card is wired to the action');
ok(/game\.settings\.register\(MODULE_ID, 'assistantCharacters'/.test(read('scripts/core/SettingsManager.js')), 'the setting is registered');

// ═══ 4. source guards ═══
const walk = (d, out = []) => { for (const f of readdirSync(`${ROOT}/${d}`)) { const p = `${d}/${f}`; if (statSync(`${ROOT}/${p}`).isDirectory()) walk(p, out); else if (p.endsWith('.js')) out.push(p); } return out; };
const ALLOWED = new Set(['scripts/utils/helpers.js', 'scripts/utils/emailDirectory.js']); // emailDirectory reads plain rows ToolsTab builds with isPlayerCharacter
const direct = [], ownerLoops = [];
for (const f of walk('scripts')) {
  if (ALLOWED.has(f)) continue;
  const src = read(f);
  src.split('\n').forEach((line, i) => {
    if (/(\?\.|\.)hasPlayerOwner\b/.test(line)) direct.push(`${f}:${i + 1}`);
    if (/!\s*(\w+)\.isGM\s*&&[^;]*\.testUserPermission\??\.?\(\s*\1\s*,\s*['"]OWNER/.test(line)) ownerLoops.push(`${f}:${i + 1}`);
  });
}
ok(direct.length === 0, `no direct .hasPlayerOwner read outside helpers.js — use isPlayerCharacter (${direct.join(', ') || 'none'})`);
ok(ownerLoops.length === 0, `no "!u.isGM && actor.testUserPermission(u, 'OWNER')" owner lookup — use playerOwnersOf (${ownerLoops.join(', ') || 'none'})`);
const mcs = read('scripts/services/MasterContactService.js');
ok(/isPlayerCharacter\(actor\)/.test(mcs), 'MasterContactService decides player / npc with isPlayerCharacter');
ok(/isAssistantGM\(user\)/.test(read('scripts/ui/MessageViewer/MessageViewerApp.js')), "the GM's character switcher lists an Assistant GM's character");
ok(/isAssistantGM\(user\)/.test(read('scripts/ui/AdminPanel/tabs/OverviewTab.js')), 'the Overview table roster lists an Assistant GM with a character');

console.log(`test-player-owner: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
