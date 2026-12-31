// The shared picker with many groups (Aegaeon's group, 2026-12-30: 502 scenes in dozens of folders; the search counted
// "2 / 502" but showed nothing to click). The folder chips never shrink, so they left the list no height.
// Drives the REAL popHtml / fitChips. The pixel side is dev/mockups/scope-picker-probe.html.
import { readFileSync } from 'node:fs';
const ROOT = new URL('../../../', import.meta.url);
const { ScopePicker, popHtml, fitChips } = await import(new URL('scripts/utils/scopePicker.js', ROOT));
let bad = 0, n = 0; const ok = (c, m) => { n++; if (!c) { bad++; console.log('FAIL', m); } };

const items = []; for (let i = 0; i < 500; i++) items.push({ id: `s${i}`, name: `Map ${i}`, group: `Folder ${i % 34}` });
items.push({ id: 'd1', name: 'Dystopian City Street - Day', group: 'Streets <b>' }, { id: 'd2', name: 'Dystopian City Street - Night', group: 'Streets <b>', meta: 'Dead zone' });
const cfg = { noun: 'scene', nouns: 'scenes', items, pinned: [{ id: 'v', name: 'Alley', meta: 'The scene you are viewing' }] };
ScopePicker.html('p', cfg);
const chips = (h) => [...h.matchAll(/data-c="([^"]*)"><span class="l">([^<]*)<\/span><span class="n">(\d+)</g)].map((m) => [m[1], +m[3]]);
const rows = (h) => [...h.matchAll(/data-scope-row="p" data-v="([^"]*)"/g)].map((m) => m[1]);

let h = popHtml('p');
ok(chips(h).length === 36 && chips(h)[0][1] === 502, 'no search: All + every folder, full counts');
ok(rows(h).length === 503 && !/class="mt">Folder/.test(h), 'no search: every scene plus the pinned one; rows do not repeat their folder');

// a document that hands the module's own listeners our events
const L = {}; const nodes = {};
class El { constructor(d = {}) { this.dataset = d; } closest(sel) { const k = sel.match(/data-([a-z-]+)/)[1].replace(/-(\w)/g, (_, c) => c.toUpperCase()); return k in this.dataset ? this : null; } }
globalThis.Element = El; globalThis.window = { addEventListener() {} };
globalThis.document = { addEventListener: (t, fn) => { (L[t] ||= []).push(fn); }, querySelector: () => null, querySelectorAll: () => [], createElement: () => new El() };
delete globalThis.__ncmScopePickerWired;
const live = await import(new URL('scripts/utils/scopePicker.js?live', ROOT));
live.ScopePicker.html('p', cfg);
const type = (v) => { const t = new El({ scopeQ: 'p' }); t.value = v; t.selectionStart = v.length; L.input.forEach((f) => f({ target: t })); return live.popHtml('p'); };
const click = (d) => { L.click.forEach((f) => f({ target: new El(d), stopPropagation() {}, preventDefault() {} })); return live.popHtml('p'); };

h = type('dystopian city st');
ok(rows(h).join() === 'd1,d2' && />2 \/ 502</.test(h), 'searching: the two matches are rows to click');
ok(JSON.stringify(chips(h)) === JSON.stringify([['all', 2], ['g:Streets &lt;b&gt;', 2]]), 'searching: only the folder with matches, counting matches');
ok(/class="mt">Streets &lt;b&gt;<\/div>/.test(h) && /class="mt">Streets &lt;b&gt; · Dead zone<\/div>/.test(h), 'each result says its folder, escaped, and keeps its own note');
h = type('map 1'); ok(chips(h).every(([, c]) => c > 0) && chips(h).length > 5, 'a wider search keeps every folder that has a match');
type(''); click({ scopeChip: 'p', c: 'g:Folder 3' }); h = type('dystopian');
ok(chips(h).some(([c, k]) => c === 'g:Folder 3' && k === 0) && /Show all/.test(h), 'a picked folder with no match stays, and "Show all" is offered');
h = click({ scopeChip: 'p', c: 'all' }); ok(rows(h).join() === 'd1,d2', '"Show all" brings the matches back');
type(''); h = click({ scopeMore: 'p' }); ok(/class="chips is-all"/.test(h), '"+N more" opens the chips');
h = click({ scopeChip: 'p', c: 'g:Folder 9' }); ok(!/is-all/.test(h) && rows(h).filter((r) => r !== 'v').every((r) => +r.slice(1) % 34 === 9), 'picking a folder there folds them again and filters');
h = click({ scopeRow: 'p', v: 's9' }); ok(live.ScopePicker.value('p').join() === 's9', 'a click on a result picks it');

// a small picker is unchanged
live.ScopePicker.html('few', { nouns: 'networks', items: [{ id: 'a', name: 'A', group: 'X' }, { id: 'b', name: 'B', group: 'Y' }] });
ok(chips(live.popHtml('few')).length === 3, 'two groups: three chips');

// ── the fold, over chips that wrap like the real ones (312px wide, 24px a row) ──
const box = (count, on = 0) => {
  const kids = []; const cls = new Set(['chips']);
  const mk = (w, isOn) => ({ w, hidden: false, className: '', dataset: {}, textContent: '', classList: { contains: (c) => c === 'on' && isOn },
    get offsetTop() { let x = 0, y = 0; for (const k of kids) { if (k.hidden) continue; if (x && x + k.w > 312) { x = 0; y += 24; } if (k === this) return y; x += k.w + 4; } return 0; },
    after(o) { const i = kids.indexOf(o); if (i >= 0) kids.splice(i, 1); kids.splice(kids.indexOf(this) + 1, 0, o); } });
  for (let i = 0; i < count; i++) kids.push(mk(60 + (i * 37) % 90, i === on));
  document.createElement = () => mk(70, false);
  const b = { querySelectorAll: () => kids.slice(), append: (o) => kids.push(o), classList: { remove: (c) => cls.delete(c) } };
  return { pop: { dataset: { scopePop: 'fit' }, querySelector: () => b }, kids, shown: () => kids.filter((k) => !k.hidden) };
};
for (const count of [1, 4, 5, 8, 12, 35, 120]) for (const on of [0, count - 1]) {
  const t = box(count, on); live.fitChips(t.pop);
  const shown = t.shown(), more = t.kids.find((k) => k.className === 'chip more');
  ok(new Set(shown.map((k) => k.offsetTop)).size <= 2, `${count} chips, #${on} picked: never more than two rows`);
  ok(shown.some((k) => k.classList.contains('on')), `${count} chips, #${on} picked: the picked one is in sight`);
  ok(!more ? shown.length === count : more.textContent === `+${count - (shown.length - 1)} more`, `${count} chips, #${on} picked: "+N more" counts what is hidden`);
}

const css = readFileSync(new URL('styles/components/scope-picker.css', ROOT), 'utf8').replace(/\r\n/g, '\n');
ok(/\.chip\[hidden\] \{ display: none !important; \}/.test(css) && /\.chips\.is-all \{ max-height: 150px;[^}]*overflow-y: auto/.test(css), 'hidden chips stay hidden; the opened chips scroll in their own box');
console.log(bad ? `${bad} FAILED of ${n}` : `ALL PASS (${n})`); process.exit(bad ? 1 : 0);
