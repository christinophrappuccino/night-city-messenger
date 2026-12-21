// NCM batch (Aegaeon 2026-12-21, on a payphone as a player): an ICE-locked contact showed its name and number in the
// booth's Book; contacts in groups did not show to be called. Run as the GM after reloading the world. No world
// writes. Whispers a PASS/FAIL card + a by-hand list. Checks every player character's contacts.
(async () => {
  const results = [];
  const check = (name, pass, note = '') => results.push({ name, pass: !!pass, note });
  const MID = 'night-city-messenger';
  const base = `/modules/${MID}/scripts`;
  try {
    if (!game.user.isGM) throw new Error('Run as a GM');
    const PN = await import(`${base}/utils/phoneNumbering.js`);
    const T = await import(`${base}/ui/MessageViewer/callsTab.js`);
    const B = await import(`${base}/ui/Calls/boothMarkup.js`);
    const H = await import(`${base}/utils/helpers.js`);
    check('The new code is loaded', typeof PN.iceLocked === 'function' && typeof T.contactsWithoutNumber === 'function');

    // pure: a locked contact is never matched, and the Book says what it left out
    const locked = { id: 'x', name: 'Locked One', phone: '+72 NC WAT-0777', encrypted: true };
    check('A locked contact never names a call', PN.savedContactFor([locked], { number: locked.phone }) === null);
    check('…but is still found as "already held"', PN.savedContactFor([locked], { number: locked.phone }, { includeLocked: true })?.id === 'x');
    check('The Book screen says how many contacts have no number', B.bookHtml([], { noNumber: 2 }).includes('2 contacts have no number.'));

    // every player character: the book never holds a locked contact
    const pcs = H.getPlayerCharacters({ includeHidden: true });
    let lockedSeen = 0;
    for (const p of pcs) {
      const contacts = p.actor?.getFlag(MID, 'contacts') || [];
      const lockedHere = contacts.filter((c) => c.encrypted);
      lockedSeen += lockedHere.length;
      const book = T.phoneBook({ actorId: p.actorId });
      const leak = lockedHere.filter((c) => book.some((b) => b.name === c.name || (c.phone && b.number === c.phone)));
      const noNum = T.contactsWithoutNumber(p.actorId);
      check(`${p.actorName}: Book ${book.length}, no number ${noNum}, ICE-locked ${lockedHere.length}`, !leak.length, leak.length ? `leaked: ${leak.map((c) => c.name).join(', ')}` : '');
      // group members with no number on their contact card: the likely "groups don't show" cause
      const groups = p.actor?.getFlag(MID, 'contactGroups') || [];
      for (const g of groups) {
        const names = (g.members || []).map((m) => m.name).filter(Boolean);
        const without = contacts.filter((c) => names.includes(c.name) && !c.phone && !c.encrypted).map((c) => c.name);
        if (without.length) check(`${p.actorName} → group "${g.name}": members with no number (not in the Book): ${without.join(', ')}`, true, 'give them a number, or re-push the group (a push fills a missing number)');
      }
    }
    if (!lockedSeen) check('No player character holds an ICE-locked contact (by hand: push one with ICE on, see below)', true);
  } catch (err) {
    check('The test ran without an error', false, err.message);
  }
  const ok = results.every((r) => r.pass);
  const rows = results.map((r) => `<li>${r.pass ? '✔' : '✘'} ${Handlebars.escapeExpression(r.name)}${r.note ? ` — <i>${Handlebars.escapeExpression(String(r.note))}</i>` : ''}</li>`).join('');
  ChatMessage.create({ whisper: [game.user.id], content: `<b>NCM payphone Book + ICE: ${ok ? 'PASS ✔' : 'FAIL ✘'}</b><ul>${rows}</ul><p style="font-size:12px">By hand (as a player):<br>
    1. GM: give an NPC a number and ICE, push them to a character. As that player, open a payphone → Book: the NPC is not listed; Speed dial neither.<br>
    2. Agent → Calls → Contacts: same; the "no number" line does not count the locked contact.<br>
    3. Contacts window: the locked contact has no Call button.<br>
    4. Have the GM call that character from the NPC: the call screen shows only the number. Breach the contact, call again: the name shows.<br>
    5. Payphone → Book with a contact that has no number: the screen ends with "N contacts have no number."</p>` });
})();
