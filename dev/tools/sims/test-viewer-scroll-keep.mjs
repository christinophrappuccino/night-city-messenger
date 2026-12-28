// test-viewer-scroll-keep — Aegaeon 2026-12-26: "scrolling down to read a long email, the screen resets to the top every
// 20-30 seconds, for the players and for me as GM". Every redraw of the inbox rebuilt the open message at the top, and
// anyone's mail being read, sent or deleted redrew every open inbox.
// (1) The same message / thread keeps the reader's place; a newly opened one starts at the top (a thread: on its message).
// (2) A mail event about someone else's inbox no longer redraws this one.
// (3) What is being typed in Quick reply, and the cursor, survive a redraw; a sent reply does not come back.
// Lifts the REAL methods out of MessageViewerApp.js. The real DOM redraw was measured in Foundry v13 (see the macro).
// Run: node dev/tools/sims/test-viewer-scroll-keep.mjs
import fs from 'node:fs';
import { fileURLToPath } from 'url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '');
const js = fs.readFileSync(`${ROOT}/scripts/ui/MessageViewer/MessageViewerApp.js`, 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m); } };
const method = (name) => {
  const at = js.search(new RegExp(`\\n  (async )?${name}\\(`));
  if (at < 0) throw new Error(`no ${name}`);
  return js.slice(at + 1, js.indexOf('\n  }\n', at) + 4).trim();
};
const proto = new Function(`return { ${['_settleDetailScroll', '_isForThisInbox', '_onMailEvent'].map(method).join(',\n')} };`)();

// ═══ 1. where the open message sits after a redraw ═══
// a redraw: new elements, whose scrollTop Foundry has already set back to where the reader was
const page = ({ body = null, thread = null, entry = null }) => {
  const els = { '.ncm-viewer__detail-body': body === null ? null : { scrollTop: body }, '.ncm-viewer__thread-scroll': thread === null ? null : { scrollTop: thread, clientHeight: 200 }, '.ncm-viewer__thread-entry--current': entry };
  return { els, body: els['.ncm-viewer__detail-body'], thread: els['.ncm-viewer__thread-scroll'], querySelector: (s) => els[s] ?? null };
};
const v = { ...proto, actorId: 'v' };
const draw = (id, p) => { const h = page(p); v._settleDetailScroll(h, id ? { messageId: id } : null); return h; };
ok(draw('m1', { body: 300 }).body.scrollTop === 0, 'opening a message starts at the top, even when Foundry carried the last one\'s place over');
ok(draw('m1', { body: 600 }).body.scrollTop === 600, 'a redraw of the same message keeps the reader\'s place');
ok(draw('m1', { body: 900 }).body.scrollTop === 900, '…and the next redraw too');
ok(draw('m2', { body: 900 }).body.scrollTop === 0, 'another message starts at the top');
ok(draw('m1', { body: 400 }).body.scrollTop === 0, 'going back to the first one starts at the top');
const entry = { offsetTop: 1000, clientHeight: 100 };
ok(draw('m1', { thread: 0, entry }).thread.scrollTop === 950, 'opening the thread centres the message you came from');
ok(draw('m1', { thread: 120, entry }).thread.scrollTop === 120, 'a redraw keeps your place in the thread instead of centring again');
ok(draw('m1', { body: 50 }).body.scrollTop === 0, 'closing the thread shows the message from its top');
draw(null, {});
ok(draw('m1', { body: 70 }).body.scrollTop === 0, 'closed and opened again: from the top');
v.actorId = 'judy';
ok(draw('m1', { body: 70 }).body.scrollTop === 0, 'the same group mail in another character\'s inbox is a new open');

// ═══ 2. whose event is it ═══
const contacts = { rogue: { id: 'rogue', actorId: 'rogueActor' }, fixer: { id: 'fixer' }, mask: { id: 'mask', identityOf: 'fixer' }, nix: { id: 'nix', actorId: 'v' } };
globalThis.game = { nightcity: { masterContactService: { getContact: (id) => contacts[id] || null } } };
const mine = (actorId, data) => ({ ...proto, actorId })._isForThisInbox(data);
ok(!mine('v', { actorId: 'judy', messageId: 'x' }), 'Judy reading her mail is not V\'s');
ok(mine('v', { actorId: 'v', messageId: 'x' }), 'V\'s own is');
ok(!mine('v', { toActorId: 'judy', fromContactId: 'rogue' }), 'an NPC writing to Judy is not V\'s');
ok(mine('v', { toActorId: 'judy', fromActorId: 'v' }), 'V writing to Judy is (the Sent copy)');
ok(mine('v', { toContactId: 'nix' }), 'mail to V\'s alias lands in V\'s inbox');
ok(mine('fixer', { toContactId: 'mask' }), 'mail to an NPC\'s alias lands in the NPC\'s inbox');
ok(mine('rogue', { actorId: 'rogueActor' }) && mine('rogueActor', { toContactId: 'rogue' }), 'an NPC\'s contact and its actor are the same inbox, both ways');
ok(mine('v', { messageId: 'x' }) && mine('v', undefined) && mine(null, { actorId: 'judy' }), 'an event that names no inbox, or a viewer with none, still redraws');
delete game.nightcity.masterContactService;
ok(!mine('v', { actorId: 'judy' }) && mine('v', { actorId: 'v' }), 'works before the contact directory is up');

let redraws = 0;
const app = (drawer) => ({ ...proto, actorId: 'v', element: { querySelector: () => drawer }, _debouncedRender: () => { redraws++; } });
app(null)._onMailEvent({ actorId: 'judy' }); ok(redraws === 0, 'someone else\'s mail: no redraw');
app({})._onMailEvent({ actorId: 'judy' }); ok(redraws === 1, 'the GM\'s inbox list is open: redraw, its unread counts changed');
app(null)._onMailEvent({ actorId: 'v' }); ok(redraws === 2, 'our mail: redraw');

// ═══ 3. Quick reply ═══
{
  const base = { _preSyncPartState() { this.superCalled = true; } };
  const q = { __proto__: base, ...new Function(`return { ${['_keepQuickReply', '_sendCustomReply'].map(method).join(',\n')} };`)(), actorId: 'v' };
  // the real override, with its super call pointed at the stand-in
  q._preSyncPartState = new Function('base', `return { ${method('_preSyncPartState').replace('super._preSyncPartState(', 'base._preSyncPartState.call(this, ')} }._preSyncPartState;`)(base);
  const doc = globalThis.document = { body: {}, activeElement: null };
  const box = () => ({ value: '', selectionStart: 0, selectionEnd: 0, focus() { doc.activeElement = this; }, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } });
  const pane = (b) => ({ b, querySelector: () => b });
  let now = pane(null);
  Object.defineProperty(q, 'element', { get: () => now });
  // one redraw as Foundry does it: read the old, swap (the focused element is gone), then _onRender
  const redraw = (id, next = box(), stolenBy = null) => {
    const el = pane(next);
    q._preSyncPartState('viewer', el, now, {});
    doc.activeElement = stolenBy || doc.body; now = el;
    q._keepQuickReply(el, id ? { messageId: id } : null);
    return next;
  };
  const type = (t, a = t.length, b = a) => { now.b.value = t; now.b.focus(); now.b.setSelectionRange(a, b); };
  redraw('m1'); type('half typed', 4, 6);
  let b = redraw('m1');
  ok(b.value === 'half typed' && doc.activeElement === b && b.selectionStart === 4 && b.selectionEnd === 6, 'a redraw keeps the text, the cursor and the selection');
  ok(q.superCalled, 'Foundry\'s own carry-over (the scroll) still runs');
  b = redraw('m1'); ok(b.value === 'half typed' && doc.activeElement === b, '…and the next redraw too');
  const search = {}; b = redraw('m1', box(), search);
  ok(b.value === 'half typed' && doc.activeElement === search, 'the cursor is never taken from another field');
  redraw('m1', null); redraw('m1', null); b = redraw('m1');
  ok(b.value === 'half typed' && doc.activeElement !== b, 'opening the thread and coming back keeps the text');
  b = redraw('m2'); ok(b.value === '', 'another message starts with an empty box');
  b = redraw('m1'); ok(b.value === '', '…and the text does not follow you back');
  type('for m1'); redraw('m1', null); redraw('m2', null); b = redraw('m2'); ok(b.value === '', 'nor through a thread into another message');

  const sent = []; let answer = true;
  q._sendQuickReply = async (t) => { sent.push(t); redraw('m2'); return answer; };   // the window redraws while it sends
  type('on my way'); await Promise.all([q._sendCustomReply(), q._sendCustomReply()]);
  ok(sent.length === 1 && now.b.value === '', 'a sent reply leaves the box empty, and a double Enter sends once');
  answer = false; type('did not go'); await q._sendCustomReply();
  ok(now.b.value === 'did not go', 'a reply that failed comes back to the box');
  q._sendQuickReply = async () => { redraw('m3'); return false; };
  await q._sendCustomReply(); ok(now.b.value === '', '…but not into another message');
}

// ═══ 4. wiring ═══
const parts = js.slice(js.indexOf('static PARTS'), js.indexOf('static PARTS') + 600);
ok(/scrollable: \['\.ncm-viewer__detail-body', '\.ncm-viewer__thread-scroll'\]/.test(parts), 'both reading areas are declared scrollable, so Foundry carries their place over');
ok(/this\._settleDetailScroll\(html, context\?\.selectedMessage\)/.test(method('_onRender')), '_onRender settles the scroll for the message it drew');
ok(/this\._keepQuickReply\(html, context\?\.selectedMessage\)/.test(method('_onRender')), '_onRender puts the Quick reply back');
const sendSrc = method('_sendQuickReply');
ok(sendSrc.split('return true').length === 2 && !/return;/.test(sendSrc), '_sendQuickReply says whether it went out');
for (const e of ['MESSAGE_RECEIVED', 'MESSAGE_SENT', 'MESSAGE_READ', 'MESSAGE_DELETED', 'MESSAGE_STATUS_CHANGED', 'INBOX_REFRESH'])
  ok(js.includes(`EVENTS.${e}, (data) => this._onMailEvent(data)`), `${e} asks whose inbox it is about`);
const bridge = fs.readFileSync(`${ROOT}/scripts/integrations/DocumentSyncBridge.js`, 'utf8').replace(/\r\n/g, '\n');
const made = bridge.slice(bridge.indexOf('static _onJournalPageCreated('), bridge.indexOf('static _onJournalPageUpdated('));
ok(made.indexOf('INBOX_REFRESH') > 0 && made.indexOf('INBOX_REFRESH') < made.indexOf("endsWith('-sent')"), 'a page filed by someone else (a Sent copy, spam) refreshes its own inbox before the toast rules');
const detail = fs.readFileSync(`${ROOT}/templates/message-viewer/partials/message-detail.hbs`, 'utf8');
ok(detail.includes('ncm-viewer__detail-body') && detail.includes('ncm-viewer__thread-scroll') && detail.includes('ncm-viewer__thread-entry--current'), 'the template still uses those classes');

console.log(`test-viewer-scroll-keep: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
