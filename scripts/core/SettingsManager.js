/**
 * SettingsManager — FoundryVTT Settings Registration & Access
 * @file scripts/core/SettingsManager.js
 * @module night-city-messenger
 * @description Singleton that registers all module settings and provides
 *              typed getter/setter access. Wraps game.settings.
 */

import { MODULE_ID, DEFAULTS, SKILL_MAP } from '../utils/constants.js';
import { log } from '../utils/helpers.js';
import { SHARD_TERM_PRESETS } from '../utils/shardTerm.js';

export class SettingsManager {
  static #instance = null;

  static getInstance() {
    if (!SettingsManager.#instance) {
      SettingsManager.#instance = new SettingsManager();
    }
    return SettingsManager.#instance;
  }

  constructor() {
    if (SettingsManager.#instance) {
      throw new Error('SettingsManager is a singleton — use SettingsManager.getInstance()');
    }
    this._registered = false;
  }

  /**
   * Register all module settings. Called once during init hook.
   */
  registerAll() {
    if (this._registered) return;
    log.info('Registering settings...');

    // CPR skill choices for skill-picker settings (built from the canonical
    // SKILL_MAP; keys are proper-case skill names, grouped by stat category).
    const skillChoices = Object.fromEntries(Object.keys(SKILL_MAP).map(s => [s, s]));

    // ─── World Settings (GM only) ───

    game.settings.register(MODULE_ID, 'customNetworks', {
      name: 'Custom Networks',
      hint: 'GM-defined custom networks',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'coreNetworkOverrides', {
      name: 'Core Network Overrides',
      hint: 'GM overrides for core network settings (security, effects, theme).',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    game.settings.register(MODULE_ID, 'scheduledMessages', {
      name: 'Scheduled Messages',
      hint: 'Messages awaiting delivery',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'networkAccessLog', {
      name: 'Network Access Log (old store)',
      hint: 'Where the network access log lived until stage 2 step 13; the v7 migration moves it to the GM-only "NCM — GM logs" journal and empties this.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'masterContacts', {
      name: 'Master Contact List',
      hint: 'GM global contact directory',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'customRoles', {
      name: 'Custom Contact Roles',
      hint: 'GM-defined custom contact roles with custom icons and colors.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'requireContactVerification', {
      name: 'Require Contact Verification',
      hint: 'When enabled, players can only message contacts whose email matches the master contact directory or a registered actor. Anyone who has already messaged a character can always be answered. Disable for a more casual experience.',
      scope: 'world',       // GM-controlled, affects all players
      config: true,          // Visible in module settings
      type: Boolean,
      default: true,
      onChange: () => {
        // Refresh any open contact managers
        game.nightcity?.eventBus?.emit(EVENTS.CONTACTS_REVERIFIED);
      },
    });

    game.settings.register(MODULE_ID, 'subjectThreading', {
      name: 'Smart Conversation Grouping',
      hint: 'Group messages into a conversation thread when they share a subject and a participant, in addition to replies and forwards. Catches forwarded and older messages. Disable to thread strictly by reply/forward links.',
      scope: 'world',       // GM-controlled, affects how conversations group for everyone
      config: true,
      type: Boolean,
      default: true,
    });

    // The Agent folder that catches everything exfiltrated off a terminal —
    // downloaded mail, burned intel, captured camera frames. Default **EXFIL**:
    // the action is "exfiltrate", so the destination shares its vocabulary (the
    // old "Recovered" was the only word in the flow that didn't, and it implies
    // something was LOST and found — a live-feed frame capture never was).
    // Renameable because diegetic labels vary per table, exactly like the
    // terminals' own folder names.
    game.settings.register(MODULE_ID, 'exfilFolderName', {
      name: 'Exfil Folder Name',
      hint: 'What the Agent calls the folder holding everything pulled off a terminal (downloads, burns, captured camera frames). Blank = "Exfil". Try "Salvage", "Cache", "Recovered", "The Haul"…',
      scope: 'world',
      config: true,
      type: String,
      default: 'Exfil',
    });

    // What players see a shard called. "Shard" is a 2077 word; a 2045 table
    // may want "Memory Chip". Player-facing surfaces read it through
    // scripts/utils/shardTerm.js — GM tools keep saying "shard".
    game.settings.register(MODULE_ID, 'shardTerm', {
      name: 'What Players Call a Shard',
      hint: 'The word players see for a data shard — in the Agent, the shard viewer, menus and messages. GM tools keep saying "shard". "Memory Chip" suits a 2045 game. Pick Custom to type your own below.',
      scope: 'world',
      config: true,
      type: String,
      choices: Object.fromEntries(Object.entries(SHARD_TERM_PRESETS).map(([k, v]) => [k, v.label])),
      default: 'shard',
      requiresReload: true,
    });
    // What players see a payphone called (dev, 2026-11-05: "similar to memory chip"). Read live through
    // scripts/utils/payphoneTerm.js; the map pins carry it in their label, so a change renames them.
    game.settings.register(MODULE_ID, 'payphoneTerm', {
      name: 'What Players Call a Payphone',
      hint: 'The word players see for a payphone — on the booth, on a call from one, on its map pins and in messages. GM tools keep saying "payphone". Try "Public Comm" or "Pay Terminal". Leave empty for "Payphone".',
      scope: 'world',
      config: true,
      type: String,
      default: 'Payphone',
      onChange: () => { game.nightcity?.terminalScenePins?.relabelPayphones?.(); },
    });
    game.settings.register(MODULE_ID, 'shardTermCustom', {
      name: 'Custom Shard Name',
      hint: 'Used when the setting above is Custom. Type the name, or "Name / Plural" if the plural is unusual (e.g. "Data Wafer" or "Cyberdeck Cartridge / Cyberdeck Cartridges").',
      scope: 'world',
      config: true,
      type: String,
      default: '',
      requiresReload: true,
    });

    // A name prefix stamped on every item that becomes a shard (GM convert, the
    // Encoder, a terminal burn) and taken off again when it stops being one —
    // so shards sort together and Foundry's own Items search finds them.
    game.settings.register(MODULE_ID, 'shardNamePrefix', {
      name: 'Shard Name Prefix',
      hint: 'Optional text added to the front of an item\'s name when it becomes a shard, and removed if the shard data is removed. E.g. "Chip - " or "Shard-". Leave blank to keep item names as they are.',
      scope: 'world',
      config: true,
      type: String,
      default: '',
    });

    // A shard attached to mail can be saved into the reader's inventory as their own copy (Discord, 2026-12-02).
    game.settings.register(MODULE_ID, 'shardSaveToInventory', {
      name: 'Players Can Save Mailed Shards',
      hint: 'A shard attached to a message gets a Save button: it puts a copy in the character\'s inventory, once per character. Money and programs on the copy arrive spent; they stay usable on the original. Off: only you can do it.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'conversationsEnabled', {
      name: 'Conversations',
      hint: 'Group chats beside mail, in every Agent and in Admin → Messages. Switching this reloads the world for everyone. Nothing is deleted when it is off.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: false,
      requiresReload: true,
    });
    game.settings.register(MODULE_ID, 'notifyGmConversations', {
      name: 'Conversations With NPCs',
      hint: 'One toast when a player writes in a conversation with an NPC, updated in place however many lines arrive.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });
    game.settings.register(MODULE_ID, 'conversationGmBell', {
      name: 'Conversations the GM follows', hint: 'Per conversation: count it in the GM toast or not.',
      scope: 'client', config: false, type: Object, default: {},
    });

    game.settings.register(MODULE_ID, 'emergencyChatCard', {
      name: 'Trauma Team and Backup — Chat Card',
      hint: 'Post one chat card when someone calls Trauma Team or Lawman Backup, so the table knows. It follows the caller\'s roll mode, so a whispered call stays whispered.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'notifyGmEmergency', {
      name: 'Trauma Team and Backup Calls',
      hint: 'Show the GM a toast and play a short tone whenever someone calls Trauma Team or Lawman Backup, even if their dice are hidden.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'notifyGmNpcMail', {
      name: 'Player Mail to NPCs',
      hint: 'Show the GM a toast notification whenever a player sends a message to an NPC. The NPC Inbox section in Admin → Messages is always available regardless of this setting.',
      scope: 'world',        // GM-facing; world-scoped so all GMs share it
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'autoRegisterNpcSenders', {
      name: 'Auto-Register NPC Senders',
      hint: 'When the GM sends a message from an NPC actor that is not in the Master Contact list, add it automatically (linked to the actor, with its portrait and role) and show a notice. Players can then add and reply to that sender. Turn off to keep the directory strictly hand-curated.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    // ─── Unknown-Sender Spam Filtering ───
    // When a message arrives from someone the player hasn't added as a contact,
    // it has a configurable chance of landing in Spam instead of the Inbox —
    // nudging players to check their spam folder and add their contacts.

    game.settings.register(MODULE_ID, 'spamUnknownSenderEnabled', {
      name: 'Filter Unknown Senders',
      hint: 'When ON, messages to players from senders they have NOT added as a contact may be routed to the Spam folder instead of the Inbox (silent — no new-message toast). Encourages players to check spam and save contacts.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: false,
    });

    game.settings.register(MODULE_ID, 'spamUnknownSenderChance', {
      name: 'Chance (%)',
      hint: 'Percent chance an eligible message from an un-added sender is routed to Spam. 0 = never, 100 = always.',
      scope: 'world',
      config: true,
      type: Number,
      range: { min: 0, max: 100, step: 5 },
      default: 25,
    });

    game.settings.register(MODULE_ID, 'spamUnknownSenderScope', {
      name: 'Sender Scope',
      hint: 'Which un-added senders are eligible. "Known contacts only" = the sender exists in the Master Directory / is a registered character but the player hasn\'t added them ("a contact exists but isn\'t added"). "Any un-added sender" = also includes completely unknown addresses.',
      scope: 'world',
      config: true,
      type: String,
      default: 'known',
      choices: {
        known: 'Known contacts only',
        all: 'Any un-added sender',
      },
    });

    game.settings.register(MODULE_ID, 'spamUnknownSenderExcludePlayers', {
      name: 'Exclude Player Senders',
      hint: 'When ON, messages from other player characters are never spam-filtered (keeps party comms out of spam). Only NPC / contact senders are eligible.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    // ─── Anonymous Send (GM) ───
    // A GM-only composer option that masks the sender: the recipient sees an
    // alias + a masked avatar and CANNOT resolve the real identity (the real
    // sender is stored GM-side only). Optional trace-to-unmask minigame.

    game.settings.register(MODULE_ID, 'anonSendEnabled', {
      name: 'Enable Anonymous Send',
      hint: 'Allow the GM to send messages anonymously from the composer. The recipient sees a masked avatar + alias and cannot resolve who sent it; the GM always sees the true sender (flagged SENT ANON).',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'anonDefaultStyle', {
      name: 'Default Mask',
      hint: 'Which avatar mask is pre-selected when the GM toggles Anonymous on. Filtered = their photo dimmed to a shadow; Scrambled = photo buried under static; Ghost = silhouette; Monolith = SEELE-style "SOUND ONLY" slab.',
      scope: 'world',
      config: true,
      type: String,
      default: 'scrambled',
      choices: {
        filtered: 'Filtered (dimmed photo)',
        scrambled: 'Scrambled (static)',
        ghost: 'Ghost (silhouette)',
        monolith: 'Monolith (SOUND ONLY)',
      },
    });

    game.settings.register(MODULE_ID, 'anonAllowRepliesDefault', {
      name: 'Allow Replies by Default',
      hint: 'When ON, anonymous messages can be replied to by default — the reply routes back to the real sender but stays masked to the player. The GM can override per message. When OFF, anonymous mail is one-way (no reply) unless enabled per message.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'anonTraceEnabled', {
      name: 'Trace Mechanic',
      hint: 'Allow recipients to attempt to trace (unmask) an anonymous sender via a skill check. Disable to make anonymity absolute (no in-fiction way to reveal the sender).',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'anonTraceDV', {
      name: 'Trace Difficulty (DV)',
      hint: 'Default difficulty value the recipient must beat to trace an anonymous sender. The GM can override per message.',
      scope: 'world',
      config: true,
      type: Number,
      range: { min: 4, max: 30, step: 1 },
      default: 9,
    });

    game.settings.register(MODULE_ID, 'anonTraceSkill', {
      name: 'Trace Skill',
      hint: 'CPR skill the recipient rolls to trace (unmask) an anonymous sender.',
      scope: 'world',
      config: true,
      type: String,
      default: 'Interface',
      choices: skillChoices,
    });

    // ─── Time Provider Settings ───

    game.settings.register(MODULE_ID, 'dateFormat', {
      name: 'Date Format',
      hint: 'How dates are displayed across all NCM windows.',
      scope: 'world',
      config: true,
      type: String,
      default: 'YMD',
      choices: {
        YMD: 'YYYY.MM.DD',
        DMY: 'DD.MM.YYYY',
        MDY: 'MM.DD.YYYY',
      },
    });

    game.settings.register(MODULE_ID, 'dateMonthStyle', {
      name: 'Month Style',
      hint: 'Render the month as a number (03), short name (Mar), or full name (March) across all NCM dates. Composes with the date order above — e.g. with MM.DD.YYYY + Full = "March 18, 2045".',
      scope: 'world',
      config: true,
      type: String,
      default: 'number',
      choices: {
        number: 'Number (03)',
        short: 'Short name (Mar)',
        long: 'Full name (March)',
      },
    });

    game.settings.register(MODULE_ID, 'timeFormat', {
      name: 'Time Format',
      hint: 'Display times in 24-hour (22:00) or 12-hour (10:00 PM) format across all NCM windows.',
      scope: 'world',
      config: true,
      type: String,
      default: '24h',
      choices: {
        '24h': '24-Hour (22:00)',
        '12h': '12-Hour (10:00 PM)',
      },
    });

    game.settings.register(MODULE_ID, 'timeProvider', {
      name: 'Time Source',
      hint: 'How NCM determines in-game time. Auto-detect picks the best available module. Disguised runs real-time but displays a fictional date.',
      scope: 'world',
      config: true,
      type: String,
      default: 'auto',
      choices: {
        auto: 'Auto-Detect',
        'simple-calendar': 'Calendar module (Simple Calendar or compatible)',
        'world-time': 'Foundry World Time',
        'real-time': 'Real-World Time',
        'manual': 'Manual (GM Set)',
        'disguised': 'Disguised Time',
      },
      onChange: (value) => {
        const ts = game.nightcity?.timeService;
        if (ts) {
          ts._mode = value;
          if (value === 'auto') ts._autoResolved = ts._detectBestProvider();
          log.info(`TimeService: Mode changed via settings to ${value}`);
        }
      },
    });

    game.settings.register(MODULE_ID, 'disguisedBaseTime', {
      name: 'Disguised Base Time',
      hint: 'The fictional date/time that the disguised clock started from.',
      scope: 'world',
      config: false,
      type: String,
      default: '',
    });

    game.settings.register(MODULE_ID, 'disguisedAnchor', {
      name: 'Disguised Anchor',
      hint: 'Real-world timestamp (ms) when the disguised base was set.',
      scope: 'world',
      config: false,
      type: Number,
      default: 0,
    });

    game.settings.register(MODULE_ID, 'manualTime', {
      name: 'Manual Time',
      hint: 'The GM-set manual timestamp.',
      scope: 'world',
      config: false,
      type: String,
      default: '',
    });

    // ─── Email Identity Settings ───

    game.settings.register(MODULE_ID, 'emailDomains', {
      name: 'Email Domains',
      hint: 'List of available email domains (managed via Admin Panel).',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'emailSetupRequired', {
      name: 'Require Email Setup',
      hint: 'Players must register a NET identity before using NCM messaging.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'emailAllowPlayerBurn', {
      name: 'Allow Player Identity Burn',
      hint: 'Players can burn and re-register their own NET identity.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'emailAllowCustomDomains', {
      name: 'Allow Custom Domains',
      hint: 'Players can type a custom domain instead of picking from the network list.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'emailDefaultDomain', {
      name: 'Default Email Domain',
      hint: 'Fallback domain when no network domains are configured.',
      scope: 'world',
      config: true,
      type: String,
      default: 'nightcity.net',
    });

    // ─── Data Shard Conversion Settings ───
    //
    // RETIRED 2026-09-22 — `playerShardFloor`, `playerShardSkill` and
    // `playerBlackICE` were read ONLY by the tier-gated ShardConversionFlow
    // wizard, which the Shard Encoder replaced. They are deliberately NOT
    // re-registered: a `config: true` setting that nothing reads is a knob in
    // the GM's Module Settings that silently does nothing, which is worse than
    // no knob at all. (`playerBlackICE` had already been orphaned — the Encoder
    // asks `encoderConfig.lock.blackIce`.)
    //
    // Their stored Setting documents stay on disk, inert and rollback-safe, the
    // same way the namespace migration leaves the legacy ones. Everything they
    // used to answer now lives in `encoderConfig`: who may author (`gate`),
    // what they may make (`types`), and how hard they may lock it (`lock`).

    game.settings.register(MODULE_ID, 'debugMode', {
      name: 'Debug Mode',
      hint: 'Enable verbose console logging',
      scope: 'world',
      config: true,
      type: Boolean,
      default: false,
    });

    // ─── Client Settings (per-player) ───

    game.settings.register(MODULE_ID, 'playerTheme', {
      name: 'Terminal Theme',
      hint: "Customize your terminal's appearance",
      scope: 'client',
      config: false,
      type: Object,
      default: foundry.utils.deepClone(DEFAULTS.PLAYER_THEME),
    });

    // The character this client is ACTING AS in the terminal / shard viewers
    // (rolls, siphon/claim target, skill + stat reads). Defaults to the user's
    // assigned character; the OPERATOR chip switches it. Client-scoped — it's
    // a per-player view choice, not world state.
    game.settings.register(MODULE_ID, 'hiddenCharacters', {
      name: 'Hidden Characters',
      hint: 'Actor ids left out of every character list. Edited in Admin → Tools.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    // Extra characters an Assistant GM plays, beyond the one assigned on their user
    // (Discord 2026-12-18). Foundry can't tell: an Assistant GM owns every actor.
    game.settings.register(MODULE_ID, 'assistantCharacters', {
      name: 'Assistant GM Characters',
      hint: '{ actorId: userId } — characters an Assistant GM plays. Edited in Admin → Tools.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    game.settings.register(MODULE_ID, 'operatorActorId', {
      name: 'Operator Character',
      hint: 'The character this client acts as in terminals and data shards.',
      scope: 'client',
      config: false,
      type: String,
      default: '',
    });

    game.settings.register(MODULE_ID, 'customPresets', {
      name: 'Custom Theme Presets',
      hint: 'User-saved custom theme presets.',
      scope: 'client',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'terminalPresetLibrary', {
      name: 'Terminal Preset Library',
      hint: 'GM-saved FULL terminal presets ([{ name, config }] — theme, boot, login style, screensaver, folders, account seeds).',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'accessHandoutStyle', {
      name: 'Access point handout colours',
      hint: 'How chat cards, journal links and hotbar handouts for terminals / shards are coloured: match the thing, the module default, or your own colours. Set from the Post to chat dialog.',
      scope: 'world',
      config: false,
      type: Object,
      default: { mode: 'match', custom: {} },
    });

    game.settings.register(MODULE_ID, 'terminalPinsAutoShow', {
      name: 'Terminal Pins — Auto-Show Map Notes',
      hint: 'Terminals dragged onto a scene become clickable map pins. Foundry hides map pins until a client enables "Toggle Display of Map Notes" (off by default); this auto-enables that toggle for everyone at login so terminal pins are always visible. Turn off to leave the core toggle alone.',
      scope: 'world',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'terminalThemePresets', {
      name: 'Terminal Theme Presets',
      hint: 'GM-saved terminal themes ([{ name, theme }]) — world-scoped so one look can be reused across terminals.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'contactsGroupBy', {
      name: 'Contacts Grouping',
      hint: 'How the Admin Contacts accordion groups contacts (role / org / trust / none). Client-scoped — each GM keeps their own view.',
      scope: 'client',
      config: false,
      type: String,
      default: 'role',
    });

    game.settings.register(MODULE_ID, 'masterContactGroups', {
      name: 'Contact Groups (GM)',
      hint: 'GM-made contact groups ([{ id, name, color, members[] }], members keyed by address) — pushed to players from Admin → Contacts.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'entryTemplates', {
      name: 'Entry Templates',
      hint: 'GM-saved content-entry templates ([{ id, name, type, entry }]) — reusable typed files for shards/terminals, loadable in the composer.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    // Network simulation (stage 2, step 17) — off is SIMPLE NETWORK MODE (utils/features.js, NetworkService.simple)
    game.settings.register(MODULE_ID, 'networkSimulationEnabled', {
      name: 'Network Simulation',
      hint: 'Networks, signal, dead zones, network logins and network nodes. Off (simple network mode): everyone is on CitiNet, always connected at full signal; no dead zones, no network logins, no network-restricted mail, every network requirement on shards and terminals passes, and network nodes do nothing. Your networks and nodes are kept. Switching this reloads the world for everyone.',
      scope: 'world', config: true, type: Boolean, default: true, requiresReload: true,
    });

    // Trace consequences (stage 2, step 16) — a LIVE feature (utils/features.js): no reload, read every time.
    game.settings.register(MODULE_ID, 'traceConsequencesEnabled', {
      name: 'Trace Consequences',
      hint: 'Failed hacks gain heat, alert you and show the player a trace warning. Off: a failure is still logged in Admin → Security, but nothing follows from it (no heat, no alert, no warning). Your own tools (set heat, escalate, countdowns) still work. Takes effect at once.',
      scope: 'world', config: true, type: Boolean, default: true,
    });

    // ─── Calls (dev/design/CALLS.md; edited in Admin → Phone → Settings) ───
    game.settings.register(MODULE_ID, 'callsEnabled', {
      name: 'Calls',
      hint: 'Players can call each other and your NPCs from the Agent\'s Calls tab. Off: nothing of calls is loaded (payphones, emergency and overheard calls too). Switching this reloads the world for everyone. Nothing is deleted when it is off.',
      scope: 'world', config: true, type: Boolean, default: true, requiresReload: true,
    });
    // stage 2, step 15: the parts of calls a table may not want, each a feature (utils/features.js) that needs Calls
    game.settings.register(MODULE_ID, 'payphonesEnabled', {
      name: 'Payphones',
      hint: 'Payphone booths on the map. Off: a booth says it is out of order; your payphones are kept. Needs Calls. Switching this reloads the world.',
      scope: 'world', config: true, type: Boolean, default: true, requiresReload: true,
    });
    game.settings.register(MODULE_ID, 'emergencyEnabled', {
      name: 'Emergency Lines',
      hint: 'The Trauma Team and backup lines, with their rolls and arrival countdowns. Off: those numbers do not answer. Needs Calls. Switching this reloads the world.',
      scope: 'world', config: true, type: Boolean, default: true, requiresReload: true,
    });
    game.settings.register(MODULE_ID, 'overheardEnabled', {
      name: 'Overheard Calls',
      hint: 'NPC conversations players can listen in on (scanners, taps, network nodes). Off: nothing can be overheard; your scripts are kept. Needs Calls. Switching this reloads the world.',
      scope: 'world', config: true, type: Boolean, default: true, requiresReload: true,
    });
    // calls phase 5: this browser's yes to the Dictate notice (the voice goes to the browser's speech service)
    game.settings.register(MODULE_ID, 'callDictateConsent', {
      name: 'Calls — Dictate notice accepted', scope: 'client', config: false, type: Boolean, default: false,
    });
    game.settings.register(MODULE_ID, 'callModes', {
      name: 'Calls — ways to talk', hint: 'Which of Out loud / Type / Dictate players may use (Admin → Phone → Settings).',
      scope: 'world', config: false, type: Array, default: ['loud', 'type', 'dictate'],
    });
    game.settings.register(MODULE_ID, 'callDefaultMode', {
      name: 'Calls — a call starts in', hint: 'The mode a call opens in (Admin → Phone → Settings).',
      scope: 'world', config: false, type: String, default: 'loud',
    });
    game.settings.register(MODULE_ID, 'phonePlaces', {
      name: 'Calls — places', hint: 'The starting list and what the GM changed in the place table (dev/design/PHONE-REVISION.md §18).',
      scope: 'world', config: false, type: Object, default: { list: '2045', changed: {}, added: [] },
    });
    game.settings.register(MODULE_ID, 'phoneRules', {
      name: 'Calls — number rules', hint: 'Campaign home, how far players can reach, own digits, extra lines, approval for changes.',
      scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'phoneRetired', {
      name: 'Calls — retired numbers', hint: 'Numbers that were changed, burned or deleted. Never handed out again.',
      scope: 'world', config: false, type: Array, default: [],
    });
    game.settings.register(MODULE_ID, 'phoneRequests', {
      name: 'Calls — number requests', hint: 'Players asking for a different number, waiting on the GM.',
      scope: 'world', config: false, type: Array, default: [],
    });
    game.settings.register(MODULE_ID, 'phoneLineTypes', {
      name: 'Line types', hint: 'Changes to the shipped line types, and the GM\'s own.', scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'phoneOffices', {
      name: 'Corporate offices', hint: 'Who answers each office, its art and its extensions.', scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'phoneWrittenLogs', {
      name: 'Written call logs', hint: 'Calls the GM wrote into a log by hand.', scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'phoneEmergency', {
      name: 'Trauma Team and Backup', hint: 'Plans, items, organizations and their groups.', scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'phoneEmergencyActive', {
      name: 'Emergencies on their way', hint: 'Teams that have been called and have not arrived.', scope: 'world', config: false, type: Array, default: [],
    });
    game.settings.register(MODULE_ID, 'overheardCalls', {
      name: 'Overheard calls', hint: 'Conversations between NPCs that players can listen in on.', scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'phoneEavesdrop', {
      name: 'Eavesdropping rules', hint: 'Who counts as in the room, which gear matters, what the rolls need.', scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'phoneFlagsOk', {
      name: 'Number checks marked right', hint: 'Admin → Phone → Numbers warnings the GM answered with Looks right (person|number + check).', scope: 'world', config: false, type: Array, default: [],
    });
    game.settings.register(MODULE_ID, 'phoneOrgNames', {
      name: 'Organization names and their offices', hint: 'What the GM decided for an Organization that did not match an office.', scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'payphones', {
      name: 'Payphones', hint: 'Every payphone: its number, scene, look and rules ({ [id]: payphone }). Written by the GM.', scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'payphoneStyles', {
      name: 'Saved payphone looks', hint: 'Booth looks the GM saved to reuse.', scope: 'world', config: false, type: Array, default: [],
    });
    game.settings.register(MODULE_ID, 'phoneSpecial', {
      name: 'Calls — special numbers', hint: 'Numbers with their own rules, added to the ones every world starts with.',
      scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'callRingSeconds', {
      name: 'Calls — ring time', hint: 'How long a call rings before it counts as missed.',
      scope: 'world', config: false, type: Number, default: 30,
    });
    game.settings.register(MODULE_ID, 'callUnknownNumbers', {
      name: 'Calls — a number nobody owns', hint: 'not-in-service: the caller hears that. gm: it rings the GM, who can answer as anyone.',
      scope: 'world', config: false, type: String, default: 'not-in-service',
    });
    game.settings.register(MODULE_ID, 'phoneLines', {
      name: 'Calls — line settings', hint: 'Per number: greeting and voicemail ({ [number]: { owner, greeting, voicemail } }). Written by the GM.',
      scope: 'world', config: false, type: Object, default: {},
    });
    game.settings.register(MODULE_ID, 'voicemailRecording', {
      name: 'Calls — recorded voicemail', hint: 'Players and NPCs can leave a voice message (needs a microphone and a secure connection). Off: typed and read-out only.',
      scope: 'world', config: false, type: Boolean, default: true,
    });
    game.settings.register(MODULE_ID, 'voicemailMaxSeconds', {
      name: 'Calls — longest voice message (seconds)', hint: 'A recording stops at this length.',
      scope: 'world', config: false, type: Number, default: 60,
    });
    game.settings.register(MODULE_ID, 'voicemailKeepDays', {
      name: 'Calls — keep recordings for (days)', hint: 'Older recordings are cleared from voicemails (their words stay). 0 = keep forever.',
      scope: 'world', config: false, type: Number, default: 30,
    });
    game.settings.register(MODULE_ID, 'callTranscriptNotice', {
      name: 'Calls — tell players the GM can read typed calls',
      hint: 'A line under the type bar on a call: the GM can read what is typed (it is kept in the call log).',
      scope: 'world', config: false, type: Boolean, default: true,
    });
    game.settings.register(MODULE_ID, 'callSilent', {
      name: 'Calls — silent mode', hint: 'Calls ring without a sound on this computer; the call screen still shows.',
      scope: 'client', config: false, type: Boolean, default: false,
    });
    game.settings.register(MODULE_ID, 'callScheme', {
      name: 'Calls — colours', hint: 'The call screen\'s colours on this computer: { scheme: ncm | 2077 | theme | custom, ring, live }.',
      scope: 'client', config: false, type: Object, default: { scheme: 'ncm', ring: '#ff9d00', live: '#7cff4f' },
    });

    game.settings.register(MODULE_ID, 'messageTemplates', {
      name: 'Message Templates (GM)',
      hint: 'GM-saved mail the composer can insert ([{ id, name, subject, body, priority, encryption, selfDestruct, createdAt }]) — the composer\'s Templates menu.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'shardThemePresets', {
      name: 'Saved Shard Looks',
      hint: 'GM-saved data-shard themes ([{ name, theme }]) — palette, fonts and wallpaper only. Deliberately carries NO security block: several shipped presets ship Black ICE, and applying something labelled "a look" must never arm a shard.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'shardPresetLibrary', {
      name: 'Shard Preset Library',
      hint: 'Full GM-authored shard setups ([{ name, config }]) — look, startup and identity, and ONLY if the GM ticked the box when saving, the security block too. Stamp out more shards like one you already built.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'programLibrary', {
      name: 'Program Library',
      hint: 'GM-authored programs from the Malware Workshop ([{ id, name, group, icon, program }]) — reusable malware/payload definitions, buildable onto any shard or NPC.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'adminTheme', {
      name: 'Admin Panel Theme',
      hint: 'Appearance of the GM Admin Panel (separate from the player theme).',
      scope: 'client',
      config: false,
      type: Object,
      default: foundry.utils.deepClone(DEFAULTS.ADMIN_THEME),
    });

    // GM view: show the GM's OWN immersive windows (message viewer, composer,
    // contacts) in the admin theme + text size for readability. Toggled from
    // those windows' header menus; players are never affected.
    game.settings.register(MODULE_ID, 'gmViewAdminTheme', {
      name: 'GM View (Messenger windows in the admin theme)',
      hint: 'When on, the GM sees the message viewer, composer, and contacts in the Admin Panel theme and text size. Toggle it from those windows\' header menu to check what players see.',
      scope: 'client',
      config: false,
      type: Boolean,
      default: true,
    });

    // ── Shard Encoder (player-facing shard / program authoring) ──
    // Stores ONLY what the GM changed; EncoderModel.resolveEncoderConfig layers it over
    // ENCODER_DEFAULTS so new defaults reach existing worlds without a migration.
    // Edited in Admin → Shards → Player Authoring (EncoderConfigApp).
    game.settings.register(MODULE_ID, 'encoderConfig', {
      name: 'Shard Encoder — Player Authoring',
      hint: 'What players may encode onto a shard, with which skill, on which blanks.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    // Per-player accessibility options for the FUI windows (utils/legibility.js):
    // text size, contrast, motion, density, outlines, plain font, details-open.
    game.settings.register(MODULE_ID, 'legibilityPrefs', {
      name: 'Legibility Options',
      hint: 'Your own text size, contrast and motion preferences for the Encoder and other FUI windows.',
      scope: 'client',
      config: false,
      type: Object,
      default: {},
    });

    game.settings.register(MODULE_ID, 'operatorGate', {
      name: 'Operator Capability Gate',
      hint: 'WHO can use the OPERATOR tools (upload / hacking). Default is ungated; a GM can require a role / skill rank / gear so netrunning is limited to capable characters.',
      scope: 'world',
      config: false,
      type: Object,
      default: foundry.utils.deepClone(DEFAULTS.OPERATOR_GATE),
    });

    /*
     * HOW gated hack/upload actions resolve (design §5) — the sibling of
     * operatorGate (WHO can act). auto: roll it, self-contained (default —
     * an abstraction of netrunning). flagged: roll it, but post a GM card
     * naming the NET-action shape so the table can fold it into their run.
     * gm: don't roll — the netrunner runs the NET at the table and the GM
     * calls pass/fail (NCM is just the state layer). Edited in Admin →
     * Security next to Operator Access; per-terminal override in the
     * terminal config ('inherit' follows this).
     */
    game.settings.register(MODULE_ID, 'hackResolution', {
      name: 'Netrunning Resolution',
      hint: 'How hack/upload checks resolve: auto-roll, auto-roll + GM NET-action card, or GM-adjudicated at the table.',
      scope: 'world',
      config: false,
      type: String,
      choices: { auto: 'Auto-roll', flagged: 'Auto-roll + NET card', gm: 'GM adjudicates' },
      default: 'auto',
    });

    // Countermeasure visibility (2026-10-27) — who can tell what is guarding a
    // lock (ICE, its damage, a trace, the attempt limit) and whether the DV
    // shows. Edited in Admin → Security → Hacking rules; rules in
    // utils/countermeasures.js. Default mode 'open' = the old behaviour.
    game.settings.register(MODULE_ID, 'countermeasureVisibility', {
      name: 'Countermeasure Visibility',
      hint: 'Who can tell what is guarding a lock — ICE, its damage, traces, the attempt limit — and whether the DV shows before a roll. Edited in Admin → Security.',
      scope: 'world',
      config: false,
      type: Object,
      default: { mode: 'open' },
    });

    game.settings.register(MODULE_ID, 'roleAbilityRoll', {
      name: 'Role Ability Rolls (Interface)',
      hint: 'How a role ability such as Interface is rolled anywhere the module asks for it (network and terminal logins, shard breaches, hacks). "Rank only" is the rulebook’s rank + 1d10, the default; "Stat + rank" also adds TECH. DVs for Interface are set for rank + 1d10, so switching to stat + rank makes them much easier.',
      scope: 'world',
      config: true,
      type: String,
      choices: { rank: 'Rank only + 1d10 (rulebook)', stat: 'Stat + rank + 1d10 (TECH for Interface)' },
      default: 'rank',
    });

    // Which saved records the Interface DV upgrade (MigrationRunner v3) has already moved: a crash must not move one twice.
    // v3's crash-resume ledger; emptied by migration v8 once v3 has run (stage 2, step 13)
    game.settings.register(MODULE_ID, 'ifaceShiftDone', { scope: 'world', config: false, type: Object, default: {} });

    game.settings.register(MODULE_ID, 'watchMode', {
      name: 'Watching Other Players',
      hint: 'Whether the rest of the table can watch a player work a terminal, shard or network node, as a read-only copy of their screen. "Players choose" gives them an eye button on the window.',
      scope: 'world',
      config: true,
      type: String,
      choices: { player: 'Players choose', always: 'Every session can be watched', off: 'Off' },
      default: 'player',
    });

    game.settings.register(MODULE_ID, 'askBeforeRoll', {
      name: 'Ask Before Rolling',
      hint: 'Show the roll panel (the formula, your chance, Luck and a modifier) before a skill check. Off: checks roll straight away, with no Luck or modifier.',
      scope: 'client',
      config: true,
      type: Boolean,
      default: true,
    });

    game.settings.register(MODULE_ID, 'securityLogSeen', {
      name: 'Security Log Last Seen',
      hint: 'Client timestamp of the last time this GM opened the Admin Security tab — drives the NEW markers.',
      scope: 'client',
      config: false,
      type: Number,
      default: 0,
    });

    game.settings.register(MODULE_ID, 'traceLog', {
      name: 'Trace Log (old store)',
      hint: 'Where the trace log lived until stage 2 step 13; the v7 migration moves it to the GM-only "NCM — GM logs" journal and empties this.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    // Who is locked out of what, and the tries used, kept across reloads (audit D3). Written by the active GM only.
    game.settings.register(MODULE_ID, 'securityLockouts', {
      name: 'Security Lockouts',
      hint: 'Saved lockouts and tries per character and target. Kept by the GM; expired entries drop out.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    // API v2.2.0 (hud.countdown): timers another module shows in the trace HUD. Never traces, never adds heat.
    game.settings.register(MODULE_ID, 'hudTimers', {
      name: 'HUD Timers',
      hint: 'Countdowns other modules show in the trace HUD (a Response on its way, a generator spinning up). Not traces.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'traceCountdowns', {
      name: 'Trace Countdowns',
      hint: 'Active "the corp found you" trace countdowns (GM escalation). Fire on expiry via the time provider.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    /**
     * What happens when a planted program's trigger matches (e.g. the target logs
     * in). The default PROPOSES rather than auto-fires because a plant firing may
     * be the moment the table wants to actually run the NET — but that intent was
     * invisible, so the prompt now says so, and a table that doesn't play it that
     * way can just switch this to Automatic.
     */
    game.settings.register(MODULE_ID, 'residentFireMode', {
      name: 'Planted Programs — When They Fire',
      hint: 'A planted program (an uploaded forgery) waits for its trigger, e.g. the target\'s next login. '
        + 'Automatically (default): it fires the moment it triggers and the GM is just told. '
        + 'Ask me: the GM gets a prompt to fire, defuse, or leave it — the pause where a table can run the netrun before deciding. '
        + 'Only when I say so: it never prompts; it waits for you to fire it from Admin → Security.',
      scope: 'world',
      config: true,
      type: String,
      default: 'auto',
      choices: {
        auto: 'Automatically, no prompt',
        propose: 'Ask me (pause for the netrun)',
        manual: 'Only when I say so (Security tab)',
      },
    });

    game.settings.register(MODULE_ID, 'securityAlertLevel', {
      name: 'Security Alert Level',
      hint: 'How loudly the GM is pinged when a trace fires: every / serious / off. The log always records regardless.',
      scope: 'client',
      config: false,
      type: String,
      default: 'serious',
    });

    // Admin → Messages (2026-10-27): the "answered" marker for Needs a reply
    // ({ [baseMessageId]: isoTimestamp }) and the persistent delivery-failure
    // log behind Outbox → Didn't arrive (MessageService.recordDeliveryFailure).
    // Networks → Scenes → In compendiums: coverage for scenes still in a pack, keyed by the PACK uuid and applied
    // when the scene is imported (NetworkService.applyScenePrewire, the createScene hook in registerNetworkSystem).
    game.settings.register(MODULE_ID, 'scenePrewire', {
      name: 'Scene Pre-wiring',
      hint: 'Networks for compendium scenes, applied when one is imported ({ [packUuid]: { nets, start, dead } }). Admin → Networks → Scenes.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    // Network nodes (dev/design/NETWORK-NODES.md): the physical things that carry a network into a scene.
    // { [nodeId]: node } — rules in utils/networkNodes.js, writes through NetworkService (GM; players relay).
    game.settings.register(MODULE_ID, 'soundOverrides', {
      name: 'Sound Replacements',
      hint: 'The GM\'s own files for NCM sounds ({ [soundId]: { src, volume, off } }). Admin → Tools → Sounds.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    game.settings.register(MODULE_ID, 'networkNodes', {
      name: 'Network Nodes',
      hint: 'Routers, relays and masts that carry a network into a scene ({ [nodeId]: node }). Admin → Networks → a network → Nodes.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    // Jacking into a network node (utils/jackIn.js): ONLY what the GM changed; resolveJackIn layers it over the defaults.
    // Admin → Security → Hacking rules → Jacking in.
    game.settings.register(MODULE_ID, 'jackInRules', {
      name: 'Jacking In Rules',
      hint: 'How a character jacks into a network node and what they can do inside. Admin → Security → Hacking rules → Jacking in.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    game.settings.register(MODULE_ID, 'npcMailAnswered', {
      name: 'NPC Mail Answered',
      hint: 'Player mail the GM marked answered without replying ({ [messageId]: timestamp }). Admin → Messages → Needs a reply.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    game.settings.register(MODULE_ID, 'deliveryFailures', {
      name: 'Delivery Failures',
      hint: 'Mail that was refused or failed to deliver (newest first, capped). Admin → Messages → Outbox → Didn\'t arrive.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'traceHeat', {
      name: 'Trace Heat',
      hint: 'Per-(object × actor) heat accrued from traces ({ [objectId]: { [actorId]: { value, ts } } }); decays over game time.',
      scope: 'world',
      config: false,
      type: Object,
      default: {},
    });

    game.settings.register(MODULE_ID, 'recycleBin', {
      name: 'Recycle Bin',
      hint: 'GM-only quarantine of entries removed by the malware `wipe` effect ([{ id, ts, hostName, journalId, pageData, wipedBy }]). Restorable / permanently emptiable from the Admin Security tab — a wipe is never a hard delete until the GM empties it.',
      scope: 'world',
      config: false,
      type: Array,
      default: [],
    });

    game.settings.register(MODULE_ID, 'namespaceMigrationDone', {
      name: 'Namespace Migration Done',
      hint: 'Internal. True once this world has been checked for (and, if found, migrated from) data stored under the module\'s original id. See scripts/core/NamespaceMigration.js.',
      scope: 'world',
      config: false,
      type: Boolean,
      default: false,
    });

    game.settings.register(MODULE_ID, 'dataSchemaVersion', {
      name: 'Data Schema Version',
      hint: 'Internal. The highest MigrationRunner migration this world has applied — breaking flag-shape changes register a migration keyed above it. 0 = pre-versioning world.',
      scope: 'world',
      config: false,
      type: Number,
      default: 0,
    });

    this._registered = true;
    log.info('Settings registered');
  }

  /**
   * Get a setting value
   * @param {string} key
   * @returns {*}
   */
  get(key) {
    return game.settings.get(MODULE_ID, key);
  }

  /**
   * Set a setting value
   * @param {string} key
   * @param {*} value
   */
  async set(key, value) {
    return game.settings.set(MODULE_ID, key, value);
  }

  /**
   * The Agent's exfil-folder label (the tab AND the provenance chip read this,
   * so they can't drift apart). Blank/unset falls back to "Exfil".
   * @returns {string}
   */
  getExfilFolderName() {
    const v = String(this.get('exfilFolderName') ?? '').trim();
    return v || 'Exfil';
  }

  /** The `shardNamePrefix` setting, untrimmed on the right so "Chip - " keeps its space. '' = off. */
  getShardNamePrefix() {
    return String(this.get('shardNamePrefix') ?? '').replace(/^\s+/, '');
  }

  /**
   * Get player theme preferences (convenience)
   * @returns {object}
   */
  getTheme() {
    return this.get('playerTheme');
  }

  /**
   * Update player theme (merges with existing)
   * @param {object} updates
   */
  async setTheme(updates) {
    const current = this.getTheme();
    const merged = foundry.utils.mergeObject(current, updates, { inplace: false });
    return this.set('playerTheme', merged);
  }

  /**
   * Get GM Admin Panel theme preferences (separate from player theme).
   * @returns {object}
   */
  getAdminTheme() {
    try { return this.get('adminTheme'); } catch { return foundry.utils.deepClone(DEFAULTS.ADMIN_THEME); }
  }

  /**
   * Update the admin theme (merges with existing).
   * @param {object} updates
   */
  async setAdminTheme(updates) {
    const current = this.getAdminTheme();
    const merged = foundry.utils.mergeObject(current, updates, { inplace: false });
    return this.set('adminTheme', merged);
  }

  /** The GM's stored Shard Encoder overrides (raw — resolve with EncoderModel.resolveEncoderConfig). */
  getEncoderConfigRaw() {
    try { return this.get('encoderConfig') || {}; } catch { return {}; }
  }

  /** Replace the stored Shard Encoder overrides (GM only — world scope). */
  async setEncoderConfig(config) {
    return this.set('encoderConfig', config || {});
  }
}
