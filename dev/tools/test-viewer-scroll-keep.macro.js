// NCM batch (Aegaeon 2026-12-26: "the screen would reset the email to the top of the text every 20-30 seconds"). Run as
// the GM after reloading the world. It makes two throwaway characters with a long email, scrolls it, triggers what used to
// throw it back to the top, then deletes both characters and their inboxes. Whispers a PASS/FAIL card + a by-hand list.
(async () => {
  const results = [];
  const check = (name, pass, note = '') => results.push({ name, pass: !!pass, note });
  const M = 'night-city-messenger', ns = game.nightcity, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const made = []; let v = null;
  try {
    if (!game.user.isGM) throw new Error('Run as a GM');
    const types = game.documentTypes.Actor.filter((t) => t !== 'base');
    const make = async (name) => { const a = await Actor.create({ name, type: types.includes('character') ? 'character' : types[0] }); made.push(a); await a.setFlag(M, 'email', `${name.toLowerCase().replace(/\W/g, '')}@probe.net`); return a; };
    const a = await make('NCM Scroll Test A'), b = await make('NCM Scroll Test B');
    const long = Array.from({ length: 120 }, (_, i) => `<p>Paragraph ${i}: a very long email.</p>`).join('');
    const send = (to, subject) => ns.messageService.sendMessage({ toActorId: to.id, to: to.getFlag(M, 'email'), from: 'npc@probe.net', fromName: 'NPC', subject, body: long });
    await send(a, 'Long one'); await sleep(1100); await send(a, 'Long two'); await send(b, 'Other inbox'); await sleep(400);
    const idsOf = (x) => game.journal.contents.filter((j) => j.getFlag(M, 'actorId') === x.id).flatMap((j) => j.pages.contents).map((p) => p.getFlag(M, 'messageId')).filter(Boolean);
    const [one, two] = idsOf(a), [other] = idsOf(b);
    const { MessageViewerApp } = await import(`/modules/${M}/scripts/ui/MessageViewer/MessageViewerApp.js`);
    v = new MessageViewerApp({ actorId: a.id }); await v.render(true); await sleep(1000);
    await v._selectMessage(one); await sleep(1200);
    const body = () => v.element.querySelector('.ncm-viewer__detail-body');
    check('The long email scrolls', body().scrollHeight > body().clientHeight + 600);
    let redraws = 0; const draw = v.render.bind(v); v.render = (...x) => { redraws++; return draw(...x); };
    const run = async (name, fn, wantRedraw) => {
      body().scrollTop = 600; redraws = 0; await fn(); await sleep(900);
      const at = Math.round(body().scrollTop);
      check(name, Math.abs(at - 600) < 2 && (wantRedraw === undefined || (redraws > 0) === wantRedraw), `scroll 600 → ${at}, ${redraws} redraw(s)`);
    };
    await run('Someone reads mail in another inbox: stays put, no redraw', () => ns.messageService.markAsRead(b.id, other), false);
    await run('New mail for someone else: stays put, no redraw', () => send(b, 'More'), false);
    await run('New mail in THIS inbox: redraws and stays put', () => send(a, 'New here'), true);
    await run('A network change: redraws and stays put', () => ns.eventBus.emit('network:changed', { source: 'test' }), true);
    // Quick reply
    const box = () => v.element.querySelector('.ncm-viewer__quick-reply-input');
    box().value = 'half typed'; box().focus(); box().setSelectionRange(4, 6);
    await run('A redraw while typing a Quick reply', () => ns.eventBus.emit('network:changed', { source: 'test' }), true);
    check('Quick reply keeps its text', box().value === 'half typed', box().value);
    check('Quick reply keeps the cursor', document.activeElement === box() && box().selectionStart === 4 && box().selectionEnd === 6, `${box().selectionStart}-${box().selectionEnd}`);
    const sent = [], realSend = ns.messageService.sendQuickReply;
    try {
      ns.messageService.sendQuickReply = async (m, id, t) => { sent.push(t); await v.render(); return { success: sent.length === 1, error: 'test' }; };
      box().value = 'on my way'; await v._sendCustomReply(); await sleep(700);
      check('A sent reply leaves the box empty', sent.length === 1 && box().value === '', box().value);
      box().value = 'did not go'; await v._sendCustomReply(); await sleep(700);
      check('A reply that failed comes back (the "Reply failed: test" warning is expected)', box().value === 'did not go', box().value);
    } finally { ns.messageService.sendQuickReply = realSend; }
    await v._selectMessage(two); await sleep(900);
    check('Another message has an empty Quick reply', box().value === '', box().value);
    check('Opening another message starts at the top', body().scrollTop === 0, `scroll ${body().scrollTop}`);
  } catch (err) {
    check('The test ran without an error', false, err.message);
  }
  try { await v?.close(); } catch { /* already closed */ }
  for (const j of game.journal.contents.filter((x) => made.some((a) => a.id === x.getFlag(M, 'actorId')))) await j.delete();
  for (const a of made) await a.delete();
  const ok = results.every((r) => r.pass), esc = Handlebars.escapeExpression;
  const rows = results.map((r) => `<li>${r.pass ? '✔' : '✘'} ${esc(r.name)}${r.note ? ` — <i>${esc(String(r.note))}</i>` : ''}</li>`).join('');
  await ChatMessage.create({ whisper: [game.user.id], content: `<b>NCM long email scroll: ${ok ? 'PASS ✔' : 'FAIL ✘'}</b><ul>${rows}</ul><p style="font-size:12px">By hand, with a player logged in too:<br>
    1. Both open a long email and scroll down. The GM sends mail, switches network, reads other inboxes: neither email moves.<br>
    2. The player sends a message with their Sent folder open: it appears there by itself.<br>
    3. Open a thread, scroll it, and have someone write: it stays where you left it.<br>
    4. The player types half a Quick reply and the GM mails them: the text and the cursor stay.</p>` });
  return { ok, results };
})();
