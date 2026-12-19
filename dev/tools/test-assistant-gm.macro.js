// NCM batch (Discord 2026-12-18, CptWashu: "if I give someone an assistant GM role, their characters disappear from
// contacts"). Run as the GM after reloading the world. No world writes. Whispers a PASS/FAIL card + a by-hand list.
// Needs one user set to Assistant GM with a character assigned (User Configuration → Character).
(async () => {
  const results = [];
  const check = (name, pass, note = '') => results.push({ name, pass: !!pass, note });
  const MID = 'night-city-messenger';
  const base = `/modules/${MID}/scripts`;
  try {
    if (!game.user.isGM) throw new Error('Run as a GM');
    const H = await import(`${base}/utils/helpers.js`);
    check('The new helpers are loaded', typeof H.isPlayerCharacter === 'function' && typeof H.playerOwnersOf === 'function' && typeof H.isAssistantGM === 'function');

    const assistants = game.users.filter((u) => u.role === CONST.USER_ROLES.ASSISTANT);
    const withChar = assistants.filter((u) => u.character);
    if (!withChar.length) {
      check(`An Assistant GM with an assigned character to check (found ${assistants.length} Assistant GM(s), none with a character: skipped)`, true);
    }
    const listed = new Set(H.getPlayerCharacters({ includeHidden: true }).map((p) => p.actorId));
    for (const u of withChar) {
      const a = u.character;
      check(`${a.name} (${u.name}, Assistant GM) is a player character`, H.isPlayerCharacter(a), `Foundry's hasPlayerOwner says ${a.hasPlayerOwner}`);
      check(`${a.name} is in the player-character list (contacts, sharing, broadcast)`, listed.has(a.id));
      check(`${u.name} is the one who plays ${a.name}`, H.playerOwnersOf(a).some((x) => x.id === u.id));
    }

    // extra characters marked in Admin → Tools → Assistant GM Characters
    const marks = Object.entries(H.assistantCharacterMap?.() || {});
    check(`Assistant GM Characters setting reads (${marks.length} marked)`, typeof H.assistantCharacterMap === 'function');
    for (const [actorId, userId] of marks) {
      const a = game.actors.get(actorId), u = game.users.get(userId);
      if (!a || !u) continue;
      check(`${a.name} (marked for ${u.name}) is a player character played by ${u.name}`, H.isPlayerCharacter(a) && H.playerOwnersOf(a).some((x) => x.id === u.id) && listed.has(a.id));
    }

    // a character an Assistant GM only created (not assigned, not marked) stays an NPC
    const markedIds = new Set(marks.map(([id]) => id));
    const made = game.actors.find((a) => !a.hasPlayerOwner && !markedIds.has(a.id) && assistants.some((u) => a.ownership?.[u.id] >= 3 && u.character?.id !== a.id));
    if (made) check(`${made.name} (created by an Assistant GM, not assigned) stays an NPC`, !H.isPlayerCharacter(made));

    // the full GM's own assigned character stays out
    const gmChar = game.users.find((u) => u.role === CONST.USER_ROLES.GAMEMASTER && u.character)?.character;
    if (gmChar && !gmChar.hasPlayerOwner) check(`${gmChar.name} (the GM's assigned character) is not a player character`, !H.isPlayerCharacter(gmChar));
  } catch (err) {
    check('The test ran without an error', false, err.message);
  }
  const ok = results.every((r) => r.pass);
  const rows = results.map((r) => `<li>${r.pass ? '✔' : '✘'} ${Handlebars.escapeExpression(r.name)}${r.note ? ` — <i>${Handlebars.escapeExpression(String(r.note))}</i>` : ''}</li>`).join('');
  ChatMessage.create({ whisper: [game.user.id], content: `<b>NCM Assistant GM characters: ${ok ? 'PASS ✔' : 'FAIL ✘'}</b><ul>${rows}</ul><p style="font-size:12px">By hand (set a test user to Assistant GM with a character assigned):<br>
    1. Admin → Contacts: their character shows with the players, and in Share / Known by.<br>
    2. The GM's Messenger character switcher lists it; Admin → Overview shows them at the table.<br>
    3. Send that character mail: it lands in its inbox, the NPC Inbox list does not claim it.<br>
    4. With Calls on, call the character's number: it rings for the Assistant GM, not as an NPC line.<br>
    5. Admin → Tools → Assistant GM Characters: tick a second actor for them, Save. It joins the players in Admin → Contacts; untick it and it goes back to the NPCs. Run this macro again to check the mark.</p>` });
})();
