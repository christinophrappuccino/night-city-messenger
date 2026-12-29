/**
 * Register Network System
 * @file scripts/init/registerNetworkSystem.js
 * @module night-city-messenger
 * @description Phase 3 — Network system initialization.
 *              Registers NetworkService, SecurityService, NetworkAccessLogService,
 *              socket handlers for network state, and wires UI launch functions.
 *
 *              Priorities follow the master spec:
 *                ready/30  → NetworkService
 *                ready/40  → SecurityService
 *                ready/90  → NetworkAccessLogService
 *                ready/110 → UI launch function override (openNetworkManagement)
 */

import { ncmNotify } from '../utils/notify.js';
import { MODULE_ID, EVENTS, SOCKET_OPS } from '../utils/constants.js';
import { log, isGM } from '../utils/helpers.js';

// Services
import { NetworkService } from '../services/NetworkService.js';
import { SecurityService } from '../services/SecurityService.js';
import { ICEService } from '../services/ICEService.js';
import { NetworkAccessLogService } from '../services/NetworkAccessLogService.js';
import { TraceService } from '../services/TraceService.js';

// UI Applications
import { NetworkAuthDialog } from '../ui/NetworkManagement/NetworkAuthDialog.js';
import { CreateNetworkDialog } from '../ui/NetworkManagement/CreateNetworkDialog.js';
import { NodeConsoleApp } from '../ui/NetworkNodes/NodeConsoleApp.js';
import { NodeInspectorApp } from '../ui/NetworkNodes/NodeInspectorApp.js';
import { DeadZoneWarningApp } from '../ui/NetworkManagement/DeadZoneWarningApp.js';

// Verification
import { Phase3Verification } from '../tests/Phase3Verification.js';

export function registerNetworkSystem(initializer) {

  // ═══════════════════════════════════════════════════════════
  //  READY PHASE — Priority 30: NetworkService
  // ═══════════════════════════════════════════════════════════

  initializer.register('ready', 30, 'NetworkService', () => {
    const networkService = new NetworkService();
    game.nightcity.networkService = networkService;
    log.info('NetworkService initialized');
    // A scene imported from a compendium picks up its pre-wiring (Admin → Networks → Scenes → In compendiums).
    // Only the client that created it applies it — that is the GM who imported, so it is written once.
    Hooks.on('createScene', (scene, _opts, userId) => {
      if (userId !== game.user.id) return;
      game.nightcity?.networkService?.applyScenePrewire?.(scene);
    });
  });

  // ═══════════════════════════════════════════════════════════
  //  READY PHASE — Priority 40: SecurityService
  // ═══════════════════════════════════════════════════════════

  initializer.register('ready', 40, 'SecurityService', () => {
    const securityService = new SecurityService();
    game.nightcity.securityService = securityService;
    log.info('SecurityService initialized');
  });

  initializer.register('ready', 43, 'TraceService', () => {
    game.nightcity.traceService = new TraceService();
    log.info('TraceService initialized');
    // Countdown reaper — fires "the corp found you" on expiry (GM only, 60s).
    if (isGM()) {
      const tick = () => game.nightcity?.traceService?.reapCountdowns?.().catch(err => log.warn(`Trace countdown reap failed: ${err.message}`));
      tick();
      setInterval(tick, 60000);
    }
    // Player-facing countdown HUD (every client — filters to owned actors).
    (async () => {
      try {
        const { TraceCountdownHud } = await import('../ui/content/TraceCountdownHud.js');
        game.nightcity.traceCountdownHud = new TraceCountdownHud();
        game.nightcity.traceCountdownHud.init();
      } catch (err) { log.warn(`TraceCountdownHud init failed: ${err.message}`); }
    })();
  });

  initializer.register('ready', 42, 'ICEService', () => {
    const iceService = new ICEService();
    game.nightcity.iceService = iceService;
    log.info('ICEService initialized');
  });

  // ═══════════════════════════════════════════════════════════
  //  READY PHASE — Priority 90: NetworkAccessLogService
  // ═══════════════════════════════════════════════════════════

  initializer.register('ready', 90, 'NetworkAccessLogService', () => {
    const accessLogService = new NetworkAccessLogService();
    game.nightcity.accessLogService = accessLogService;
    log.info('NetworkAccessLogService initialized');
  });

  // ═══════════════════════════════════════════════════════════
  //  READY PHASE — Priority 95: Network Socket Handlers
  // ═══════════════════════════════════════════════════════════

  initializer.register('ready', 95, 'Network socket handlers', () => {
    const socketManager = game.nightcity.socketManager;
    const networkService = game.nightcity.networkService;
    const eventBus = game.nightcity.eventBus;

    if (!socketManager || !networkService) {
      log.warn('Network socket handlers: missing dependencies');
      return;
    }

    // ─── Network State Changed (GM → All Clients) ─────────
    // Network nodes: a player's switch-off / jam relays here; one GM lands it.
    socketManager.register(SOCKET_OPS.NETWORK_NODE_REQUEST, async (data, sender) => {
      if (!game.user.isGM) return;
      if (game.users?.activeGM && game.users.activeGM.id !== game.user.id) return;
      // Checked against the real sender (A3e): node sessions, the runner's own effects and programs.
      try { await game.nightcity?.networkService?.handleNodeRequest(data, sender ?? null); } catch (err) { log.error('Network node relay failed:', err); }
    }, { feature: 'networks' });   // simple network mode: nodes do nothing, so their requests are dropped

    socketManager.register(SOCKET_OPS.NETWORK_STATE_CHANGED, (data, sender) => {
      const { type, networkId, sceneId, isDead, actorId, actorName, isGMAction } = data;

      switch (type) {
        case 'switch':
          log.debug(`Socket: network state changed — switch to ${networkId}`, actorName ? `by ${actorName}` : '');
          // Admin → Overview "At the table": remember which network each PLAYER is on.
          if (isGM() && !isGMAction && sender) {
            (game.nightcity.playerNetworks ??= new Map()).set(sender, { networkId, at: Date.now() });
          }
          eventBus.emit(EVENTS.NETWORK_CHANGED, {
            currentNetworkId: networkId,
            sceneId,
            source: 'socket',
            actorId: actorId ?? null,
            actorName: actorName ?? null,
            isGMAction: isGMAction ?? false,
          });
          break;

        case 'hello':
          // A player's client says which network it is on at login (Admin →
          // Overview "At the table"). Record only — never a NETWORK_CHANGED, which
          // would fire the auto-spam listener on every login.
          if (isGM() && sender && networkId) (game.nightcity.playerNetworks ??= new Map()).set(sender, { networkId, at: Date.now() });
          break;

        case 'helloRequest':
          // The GM (re)loaded and asks every player which network it is on.
          if (!isGM()) {
            const nid = game.nightcity?.networkService?.currentNetworkId;
            if (nid) game.nightcity?.socketManager?.emit?.(SOCKET_OPS.NETWORK_STATE_CHANGED, { type: 'hello', networkId: nid, isGMAction: false });
          }
          break;

        case 'deadZone':
          if (networkService.simple) break;   // simple network mode: there are no dead zones
          // Dead zone toggled for a scene
          log.debug(`Socket: dead zone ${isDead ? 'on' : 'off'} for scene ${sceneId}`);
          // The scene flag is the truth and every client follows it (updateScene → syncScene, which emits the
          // connected / disconnected event once). This only covers the flag having landed before the message did.
          if (sceneId === game.scenes?.viewed?.id) networkService.syncScene();
          break;

        default:
          log.debug(`Socket: unknown network state type: ${type}`);
      }
    });

    log.info('Network socket handlers registered');
  });

  // ═══════════════════════════════════════════════════════════
  //  READY PHASE — Priority 108: Wire MessageService dead zone integration
  // ═══════════════════════════════════════════════════════════

  // Foundry draws the first scene BEFORE 'ready', so NetworkService's canvasReady hook misses it: until 2026-12-29 a
  // login ignored the scene's start network and its dead zone. Quiet (no toast, sound or log row), and before 'hello'.
  initializer.register('ready', 111, 'Connection on the first scene', () => {
    game.nightcity.networkService?.syncScene({ initial: true });
  }, { feature: 'networks' });

  // A player announces its network once at login, so the GM's Overview can show it
  // before the player ever switches (the 'hello' case above).
  initializer.register('postReady', 40, 'Network hello (player → GM)', () => {
    const ns = game.nightcity;
    // The GM asks; players answer with a 'hello' (covers a GM reload mid-session).
    if (isGM()) { ns?.socketManager?.emit?.(SOCKET_OPS.NETWORK_STATE_CHANGED, { type: 'helloRequest', isGMAction: true }); return; }
    const networkId = ns?.networkService?.currentNetworkId;
    if (networkId) ns?.socketManager?.emit?.(SOCKET_OPS.NETWORK_STATE_CHANGED, { type: 'hello', networkId, isGMAction: false });
  });

  // Network-node TAPS: a runner who tapped a node of the network a message went over gets a copy in their EXFIL
  // folder (MessageService.onDelivered, R19).
  initializer.register('ready', 107, 'Network taps on delivered mail', () => {
    game.nightcity.messageService?.onDelivered('node-taps', (recipientData) => game.nightcity.networkService?.tapDelivery?.(recipientData), { order: 20 });
  });

  initializer.register('ready', 108, 'Network ↔ MessageService integration', () => {
    const eventBus = game.nightcity.eventBus;
    const messageService = game.nightcity.messageService;
    const networkService = game.nightcity.networkService;

    if (!eventBus || !messageService || !networkService) {
      log.debug('Network ↔ MessageService integration: dependencies not ready (may not be Phase 2 yet)');
      return;
    }

    // When we leave a dead zone (NETWORK_CONNECTED), flush the message queue
    eventBus.on(EVENTS.NETWORK_CONNECTED, (data) => {
      if (data.source === 'socket' || data.reason !== 'dead_zone') {
        // Socket events mean the GM toggled dead zone off — flush our queue
        messageService.flushQueue();
      }
    });

    // When a message is about to send, check dead zone
    // (MessageService already has queue logic, but this ensures the network
    //  service state is checked even for newly-composed messages)
    log.info('Network ↔ MessageService integration wired');
  });

  // ═══════════════════════════════════════════════════════════
  //  READY PHASE — Priority 109: Wire SpamService auto-spam triggers
  // ═══════════════════════════════════════════════════════════

  initializer.register('ready', 109, 'Network ↔ SpamService auto-spam', () => {
    const eventBus = game.nightcity.eventBus;
    const spamService = game.nightcity.spamService;

    if (!eventBus || !spamService) {
      log.debug('Network ↔ SpamService: dependencies not ready');
      return;
    }

    // When a player switches networks, the GM's client receives the socket event.
    // If that network has auto-spam configured, deliver spam to the player's inbox.
    eventBus.on(EVENTS.NETWORK_CHANGED, async (data) => {
      if (!isGM()) return; // Only GM triggers auto-spam delivery
      // Auto-spam only fires when a *player* switches networks: their client
      // broadcasts a socket NETWORK_STATE_CHANGED carrying their assigned
      // character's id, which the GM receives here as source:'socket'. A GM's
      // own switch (isGMAction) or a player without an assigned character
      // (no actorId) can't drive it — that's the usual "didn't fire" cause.
      if (data.source !== 'socket') return; // Only react to remote switch events
      if (data.isGMAction) { log.debug('Auto-spam: ignoring GM-initiated network switch'); return; }
      if (!data.currentNetworkId || !data.actorId) {
        log.debug('Auto-spam: network switch missing network/actor id — the switching player likely has no assigned character', data);
        return;
      }

      try {
        const result = await spamService.onNetworkConnect(data.currentNetworkId, data.actorId);
        if (result.sent > 0) {
          log.info(`Auto-spam: delivered ${result.sent} messages to ${data.actorName || data.actorId} on network ${data.currentNetworkId}`);
        }
      } catch (err) {
        console.warn('NCM | Auto-spam delivery failed:', err);
      }
    });

    log.info('Network ↔ SpamService auto-spam wired');
  });

  // ═══════════════════════════════════════════════════════════
  //  READY PHASE — Priority 112: UI Launch Functions
  //  (Override the stubs from registerUIComponents at 110)
  // ═══════════════════════════════════════════════════════════

  initializer.register('ready', 112, 'Network UI launch functions', () => {
    const ns = game.nightcity;
    log.info('Registering network UI launch functions...');

    // ─── The Network Manager is folded into Admin → Networks (2026-10-27) ───
    // Every old opener (scene-control button, macro API, Security deep links,
    // CreateNetworkDialog) now opens that tab in its own larger window.
    // `select` grammar: NetworksTab.openTo — 'view:<v>' | 'new' | 'show:<id>' | 'log:<id>' | '<id>' (edit).
    const openNetworksTab = (select = null) => {
      if (!isGM()) {
        ncmNotify.warn('NCM | Network Management is GM-only.');
        return null;
      }
      return ns.openAdminTab?.('networks', { popout: true, select });
    };

    ns.openNetworkManagement = () => openNetworksTab();

    // Network Manager Alias
    ns.openNetworkManager = ns.openNetworkManagement;

    /** Open on one network, in the editor. @param {string} networkId */
    ns.openNetworkManagerToNetwork = (networkId) => openNetworksTab(networkId || null);

    /**
     * Open Network Manager directly to the Logs tab.
     */
    ns.openNetworkManagerToLogs = () => openNetworksTab('view:log');

    /** Open on a New network. */
    ns.openNetworkManagerToCreate = () => openNetworksTab('new');

    // ─── Network Public API Functions ───────────────────────
    ns.getCurrentNetwork = () => ns.networkService?.currentNetwork ?? null;
    ns.getSignalStrength = () => ns.networkService?.signalStrength ?? 0;
    ns.getAvailableNetworks = () => ns.networkService?.getAvailableNetworks() ?? [];

    ns.setNetwork = async (networkId) => {
      if (!isGM()) {
        ncmNotify.warn('NCM | setNetwork is GM-only.');
        return { success: false };
      }
      return ns.networkService?.switchNetwork(networkId, { force: true }) ?? { success: false };
    };

    ns.toggleDeadZone = async (sceneId, isDead) => {
      if (!isGM()) {
        ncmNotify.warn('NCM | toggleDeadZone is GM-only.');
        return;
      }
      return ns.networkService?.toggleDeadZone(sceneId, isDead);
    };

    /**
     * Attempt to connect to a network. If auth is required, shows the auth dialog.
     * @param {string} networkId
     * @returns {Promise<{ success: boolean }>}
     */
    ns.connectToNetwork = async (networkId) => {
      const networkService = ns.networkService;
      if (!networkService) return { success: false };

      const network = networkService.getNetwork(networkId);
      if (!network) {
        ncmNotify.warn('NCM | Unknown network.');
        return { success: false };
      }

      // If no auth required, or already authenticated, just switch
      if (!network.security.requiresAuth || networkService.isAuthenticated(networkId) || isGM()) {
        return networkService.switchNetwork(networkId);
      }

      // Show auth dialog
      const authResult = await NetworkAuthDialog.show(networkId);
      if (authResult.success) {
        return networkService.switchNetwork(networkId);
      }

      return { success: false, reason: 'auth_failed' };
    };

    // ─── Dead Zone Warning Overlay ────────────────────
    DeadZoneWarningApp.registerListeners();
    ns.showDeadZoneWarning = (sceneName) => DeadZoneWarningApp.show(sceneName);

    // ─── Network nodes: the console a player opens at a node (dev/design/NETWORK-NODES.md) ───
    ns.openNode = (nodeId) => NodeConsoleApp.open(nodeId);
    ns.inspectNode = (nodeId) => NodeInspectorApp.open(nodeId);
    ns.openSoundBoard = () => import('../ui/Sounds/SoundBoardApp.js').then(({ SoundBoardApp }) => SoundBoardApp.open());

    // ─── Quick Create Network Dialog ────────────────
    ns.createNetwork = (options) => CreateNetworkDialog.show(options);

    // ─── Phase 3 Verification ───────────────────────────────
    ns.verifyPhase3 = () => Phase3Verification.run();

    log.info('Network UI launch functions registered');
  });
}
