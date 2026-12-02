// Sim: the new-mail toast shows plain text, never the body's HTML (Discord report 2026-12-01:
// a "<div>" showed in the player's new-message pop-up).
//   htmlToPreview  turns a message body into one line of plain text (tags gone, block ends -> spaces,
//                  entities decoded, a tag cut off by an earlier slice dropped)
//   the toast      cleans a preview that still carries HTML (older senders, other modules) and
//                  shortens it to 60 characters
// Drives the real module code with mocked Foundry globals.
import { pathToFileURL, fileURLToPath } from 'url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '');
const imp = (p) => import(pathToFileURL(`${ROOT}/${p}`).href);
let pass = 0, fail = 0;
const ok = (cond, name) => { cond ? pass++ : (fail++, console.error('FAIL:', name)); };

globalThis.game = { user: { id: 'p1', isGM: false }, users: { get: () => null }, actors: { get: () => null }, settings: { get: () => undefined }, nightcity: {} };
globalThis.foundry = { utils: { deepClone: (o) => JSON.parse(JSON.stringify(o)), mergeObject: (a, b) => ({ ...a, ...b }), randomID: () => 'r' } };
globalThis.Hooks = { on() {}, off() {}, once() {} };
globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };

const { htmlToPreview } = await imp('scripts/utils/helpers.js');

// ═══ 1. htmlToPreview ═══
ok(htmlToPreview('<div>Meet me</div><div>at the bar</div>') === 'Meet me at the bar', 'divs become spaces, tags go');
ok(htmlToPreview('<p>One</p><p>Two<br>Three</p>') === 'One Two Three', 'paragraphs and line breaks become spaces');
ok(htmlToPreview('Tom &amp; Jerry &lt;3&nbsp;you') === 'Tom & Jerry <3 you', 'entities decode');
ok(htmlToPreview('<div>Hello</div><div cla') === 'Hello', 'a tag cut off at the end is dropped');
ok(htmlToPreview('plain text') === 'plain text', 'plain text is untouched');
ok(htmlToPreview(null) === '' && htmlToPreview(undefined) === '', 'nothing gives an empty string');
ok(htmlToPreview('<div>' + 'x'.repeat(300) + '</div>', 100).length === 100, 'kept to max characters');
ok(!/[<>]/.test(htmlToPreview('<div><b>bold</b> <i>it</i></div>')), 'no angle brackets left from markup');

// ═══ 2. the toast ═══
const { NotificationService } = await imp('scripts/services/NotificationService.js');
const svc = Object.create(NotificationService.prototype);
svc._recentMsgToasts = new Map();
Object.defineProperty(svc, 'soundService', { value: { play() {} } });
svc._updateUnreadBadge = () => {};
let shown = null;
svc.showToastV2 = (o) => { shown = o; return o; };

svc.showMessageNotification({ messageId: 'm1', fromName: 'Kofi', subject: 'Gig', preview: '<div>Meet me</div><div>at the bar</div>' });
ok(shown && !/<\/?div/.test(shown.detail), 'toast detail has no <div>');
ok(shown?.detail === 'Kofi — Gig "Meet me at the bar"', `toast reads as plain text (got ${shown?.detail})`);

shown = null;
svc.showMessageNotification({ messageId: 'm2', fromName: 'Kofi', subject: 'Long', preview: '<p>' + 'word '.repeat(40) + '</p>' });
const quoted = shown?.detail.match(/"(.*)"$/)?.[1] || '';
ok(quoted.endsWith('...') && quoted.length <= 63, 'a long preview is cut to 60 characters with ...');

shown = null;
svc.showMessageNotification({ messageId: 'm3', fromName: 'Kofi', subject: 'Empty', preview: '<div><br></div>' });
ok(shown?.detail === 'Kofi — Empty', 'a body that is only markup adds no empty quotes');

console.log(`test-toast-preview: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
