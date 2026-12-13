// Sim: scheduled mail runs on the game clock (Discord 2026-12-12).
//   A GM on Simple Calendar (2045) scheduled from the composer and saw a ~163,000-hour countdown that ticked while the
//   calendar was paused: the composer filled and picked the time on the game clock but saved the entry on the REAL
//   clock (its game/real switch was removed in March 2026, leaving `scheduleGameTime = false`).
//   1. The composer always schedules with useGameTime: true (and the dead flag is gone).
//   2. MessageService.senderInboxIdOf — the inbox the sent copy lands in — and the inbox's Scheduled list uses it,
//      so a contact-only NPC sees its own scheduled mail.
//   3. The shipped Schedule Message macro opens on the game clock, reads its field as UTC, and asks for game time.
// Drives the REAL MessageService method and the REAL macro command from the pack, with mocked globals.
import { readFileSync } from 'fs';
import { pathToFileURL, fileURLToPath } from 'url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '');
const read = (p) => readFileSync(`${ROOT}/${p}`, 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (cond, name) => { cond ? pass++ : (fail++, console.error('FAIL:', name)); };

globalThis.game = { user: { isGM: true }, settings: { get: () => undefined }, nightcity: {} };
globalThis.foundry = {
  utils: { deepClone: (o) => JSON.parse(JSON.stringify(o)), mergeObject: (a, b) => ({ ...a, ...b }), randomID: () => 'x' },
  applications: { api: { HandlebarsApplicationMixin: (B) => B, ApplicationV2: class {} } },
};
globalThis.Hooks = { on: () => {}, once: () => {}, off: () => {} };
globalThis.ui = { notifications: { info: () => {}, warn: () => {}, error: () => {} } };

// ═══ 1. Composer ═══
const composer = read('scripts/ui/MessageComposer/MessageComposerApp.js');
ok(!/scheduleGameTime/.test(composer), 'composer: the dead scheduleGameTime flag is gone');
const schedCall = composer.match(/schedulingService\?\.scheduleMessage\(\s*messageData,\s*deliveryTime,\s*\{([^}]*)\}/);
ok(!!schedCall, 'composer: the scheduleMessage call is found');
ok(schedCall && /useGameTime:\s*true\b/.test(schedCall[1]), 'composer: schedules with useGameTime: true');

// ═══ 2. senderInboxIdOf + the inbox Scheduled list ═══
const { MessageService } = await import(pathToFileURL(`${ROOT}/scripts/services/MessageService.js`).href);
const contacts = [
  { id: 'cFixer', name: 'Fixer' },                          // contact-only NPC
  { id: 'cLinked', name: 'Linked', actorId: 'aNpc' },       // contact with a character sheet
  { id: 'cRoot', name: 'Root' },                            // identity root…
  { id: 'cAlias', name: 'Alias', identityOf: 'cRoot' },     // …and its alias (shared inbox)
];
game.nightcity.masterContactService = { getAll: () => contacts, getContact: (id) => contacts.find((c) => c.id === id) || null };
const inboxOf = (d) => MessageService.prototype.senderInboxIdOf.call({}, d);
ok(inboxOf({ fromActorId: 'aV' }) === 'aV', 'actor sender → its actor inbox');
ok(inboxOf({ fromActorId: 'aNpc', fromContactId: 'cLinked' }) === 'aNpc', 'contact with a sheet → the actor inbox (as before)');
ok(inboxOf({ fromActorId: null, fromContactId: 'cFixer' }) === 'cFixer', 'contact-only NPC → its contact inbox');
ok(inboxOf({ fromContactId: 'cAlias' }) === 'cRoot', 'alias → the shared identity inbox');
ok(inboxOf({}) === null, 'no sender → null');

const svcSrc = read('scripts/services/MessageService.js');
ok(/async _createSentCopy\(data\) \{\n\s*const senderInboxId = this\.senderInboxIdOf\(data\);/.test(svcSrc), 'sent copy uses the same rule');
const viewer = read('scripts/ui/MessageViewer/MessageViewerApp.js');
ok(/scheduledRaw\s*\n\s*\.filter\(e => \(msgSvc\?\.senderInboxIdOf/.test(viewer), 'inbox Scheduled list filters by senderInboxIdOf');
ok(!/\.filter\(e => e\.messageData\?\.fromActorId === this\.actorId\)/.test(viewer), 'the fromActorId-only filter is gone');

// ═══ 3. The Schedule Message macro ═══
const pack = read('packs/ncm-macros-gm.db').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const macro = pack.find((m) => m.name === 'Schedule Message');
ok(!!macro, 'macro: Schedule Message is in the GM pack');
if (macro) {
  let dlg = null;
  const calls = [];
  game.nightcity.timeService = { getCurrentTime: () => '2045-07-14T21:30:00.000Z' };
  game.nightcity.messenger = { scheduleMessage: async (...a) => { calls.push(a); return { success: true }; } };
  globalThis.Dialog = class { constructor(o) { dlg = o; } render() { return this; } };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  await new AsyncFunction('speaker', 'actor', 'token', 'character', 'scope', macro.command)();
  ok(!!dlg, 'macro: opens its dialog');
  const val = dlg?.content.match(/name="when" type="datetime-local" value="([^"]*)"/)?.[1];
  ok(val === '2045-07-14T22:30', `macro: field opens on game time + 1 h (got ${val})`);
  // Fill the form and press Schedule.
  const fields = { from: 'Fixer', to: 'V', subject: 'Job', body: 'Meet me', when: '2045-07-15T08:05' };
  const html = { querySelector: (sel) => ({ value: fields[sel.match(/name="([^"]+)"/)[1]] }) };
  await dlg.buttons.sched.callback(html);
  ok(calls.length === 1, 'macro: schedules once');
  ok(calls[0]?.[1] === '2045-07-15T08:05:00.000Z', `macro: field read as UTC (got ${calls[0]?.[1]})`);
  ok(calls[0]?.[2]?.useGameTime === true, 'macro: asks for game time');
  // No time service (module mid-load) → real time, no throw.
  game.nightcity.timeService = null; dlg = null;
  await new AsyncFunction('speaker', 'actor', 'token', 'character', 'scope', macro.command)();
  ok(/value="\d{4}-\d\d-\d\dT\d\d:\d\d"/.test(dlg?.content || ''), 'macro: falls back to the real clock without a time service');
}

console.log(`test-schedule-game-clock: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
