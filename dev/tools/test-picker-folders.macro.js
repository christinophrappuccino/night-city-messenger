// NCM batch (Aegaeon, 2026-12-30: "narrows down the number of scenes … but doesn't filter anything out or allow
// selection from it"). Run as the GM after reloading the world. Part 1 opens the picker on 502 made-up scenes in 34
// folders (nothing is created in the world); part 2 opens the real scene picker on Networks > This scene without
// picking anything. Whispers a PASS/FAIL card + a by-hand list.
(async () => {
  const results = [], check = (name, pass, note = '') => results.push({ name, pass: !!pass, note });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), route = (p) => foundry.utils.getRoute(p);
  const { ScopePicker } = await import(route('modules/night-city-messenger/scripts/utils/scopePicker.js'));
  const id = 'macro:folders', host = document.createElement('div');
  const click = (el) => el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const pop = (k = id) => document.querySelector(`[data-scope-pop="${k}"]`), list = () => pop().querySelector('.list');
  const search = (v, k = id) => { const i = pop(k).querySelector('input'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
  const seen = (row) => { const b = row.getBoundingClientRect(); return document.elementFromPoint(b.x + 60, b.y + b.height / 2)?.closest('.row') === row; };
  try {
    if (!game.user.isGM) throw new Error('Run as a GM');
    Object.assign(host.style, { position: 'fixed', left: '140px', top: '80px', zIndex: 9999 });
    host.innerHTML = '<div class="ncm-admin-panel" data-ncm-admin-theme="clean-dark"></div>'; document.body.append(host);
    const items = Array.from({ length: 502 }, (_, i) => ({ id: `s${i}`, name: i < 2 ? `Dystopian City Street - ${i ? 'Night' : 'Day'}` : `Map ${i}`, group: i < 2 ? 'Streets and Alleys' : `Scene folder ${i % 34}` }));
    const paint = () => { host.firstElementChild.innerHTML = ScopePicker.html(id, { noun: 'scene', nouns: 'scenes', icon: 'fa-map', items }); ScopePicker.after(); };
    ScopePicker.on(id, paint); ScopePicker.set(id, ['s5']); paint(); click(host.querySelector('[data-scope-btn]')); await sleep(200);
    const rowsOfChips = new Set([...pop().querySelectorAll('.chip:not([hidden])')].map((c) => c.offsetTop)).size;
    check('34 folders: two rows of folder buttons and a "+N more"', rowsOfChips === 2 && /^\+\d+ more$/.test(pop().querySelector('.more')?.textContent ?? ''), pop().querySelector('.more')?.textContent);
    check('The scene list has room', list().clientHeight > 180, `${list().clientHeight}px`);
    click(pop().querySelector('.more'));
    check('"+N more" shows every folder and the list keeps its room', !pop().querySelector('.chip[hidden]') && list().clientHeight > 110, `${list().clientHeight}px`);
    click([...pop().querySelectorAll('.chip')].find((c) => c.dataset.c === 'g:Scene folder 33'));
    check('Picking a folder folds the rest again, with the picked one in sight', !!pop().querySelector('.more') && pop().querySelector('.chip.on')?.dataset.c === 'g:Scene folder 33' && !pop().querySelector('.chip.on').hidden);
    click(pop().querySelector('[data-c="all"]')); list().scrollTop = 900; search('dystopian city st');
    const hits = [...pop().querySelectorAll('.list .row')];
    check('A search shows both matches, on screen, from the top', hits.length === 2 && hits.every(seen) && list().scrollTop === 0, `${hits.length} rows`);
    check('Only the folder with matches is left', pop().querySelectorAll('.chip:not([hidden])').length === 2);
    click(hits[1]); await sleep(150);
    check('Clicking a result picks it and closes the picker', ScopePicker.value(id)[0] === 's1' && !pop());
    // the real tab
    const app = game.nightcity.openAdminTab('networks', { popout: true, select: 'view:scene' }); await sleep(1500);
    const btn = [...document.querySelectorAll('[data-scope-btn]')].find((b) => /:scene$/.test(b.dataset.scopeBtn) && b.offsetParent);
    click(btn); await sleep(300);
    const real = pop(btn?.dataset.scopeBtn), first = real?.querySelector('.list .row');
    check('Networks > This scene: its scenes are on screen', !!first && seen(first), `${real?.querySelectorAll('.list .row').length ?? 0} rows, list ${real?.querySelector('.list')?.clientHeight ?? 0}px`);
    if (real) { click(btn.isConnected ? btn : document.querySelector(`[data-scope-btn="${btn.dataset.scopeBtn}"]`)); await sleep(150); }
    await (await app)?.close?.();
  } catch (e) { check('The macro ran to the end', false, e.message); }
  finally { ScopePicker.close(id); host.remove(); ScopePicker.after(); }
  const bad = results.filter((r) => !r.pass).length, esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  console.log(`NCM picker folders: ${results.length - bad}/${results.length}`, results);
  await ChatMessage.create({ whisper: [game.user.id], content: `<h3>Picker with many folders: ${bad ? `${bad} FAILED` : 'all passed'}</h3><ul>${results.map((r) => `<li>${r.pass ? 'PASS' : '<b>FAIL</b>'} ${esc(r.name)}${r.note ? ` (${esc(r.note)})` : ''}</li>`).join('')}</ul><p><b>By hand:</b> Admin &gt; Networks &gt; This scene: open the scene picker, type part of a scene name, click the result. Then try it on the Terminals tab's scene picker and on Messages &gt; Who.</p>` });
  return results;
})();
