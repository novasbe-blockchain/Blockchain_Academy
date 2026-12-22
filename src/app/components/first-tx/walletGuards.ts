/**
 * Guards that keep one misbehaving wallet extension from taking the connect step down with it.
 *
 * Two extensions in one browser (Rabby and MetaMask, say) compete for `window.ethereum`: one
 * claims it with a getter-only property and the other logs "Cannot set property ethereum of
 * #<Window> which has only a getter". That message is the extensions' own business, but the
 * situation behind it is real: a provider can be half set up, can throw when it is read, or
 * can leave a request unanswered for ever. Nothing here writes to `window.ethereum`.
 *
 * No React in this file. `within` and the two readers have no wallet-library dependency.
 */
import type { Config, Connector } from 'wagmi';
import { disconnect, reconnect } from 'wagmi/actions';

/**
 * `promise`, or the result of `otherwise()` when it has not settled after `ms`.
 * `otherwise` may throw to turn the silence into a rejection. A late answer is dropped.
 */
export function within<T>(promise: Promise<T>, ms: number, otherwise: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        resolve(otherwise());
      } catch (error) {
        reject(error);
      }
    }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/** The old-style `window.ethereum`, or undefined. Reading it must not be able to throw into the page. */
export function readInjectedProvider(): object | undefined {
  try {
    const ethereum = (window as { ethereum?: unknown }).ethereum;
    return ethereum !== null && typeof ethereum === 'object' ? ethereum : undefined;
  } catch {
    return undefined;
  }
}

/** One of a provider's marker flags (`isRabby`, `isMetaMask`), read just as carefully. */
export function hasProviderFlag(provider: object | undefined, flag: string): boolean {
  try {
    return !!provider && !!(provider as Record<string, unknown>)[flag];
  } catch {
    return false;
  }
}

/** How long each wallet gets, when the page loads, to say whether it is still connected. */
const RECONNECT_PATIENCE_MS = 4_000;

/**
 * Restores the connection of a returning student, once, when the wallet tools load.
 *
 * wagmi's own reconnect asks every wallet in turn and waits for each answer without a limit,
 * so a single extension that never answers freezes the pass: the page then keeps showing the
 * address it remembered from last time as "connected", with nothing behind it and no way on.
 * Here every wallet gets `RECONNECT_PATIENCE_MS`; one that stays silent counts as "not
 * connected" and the next one is asked. `skip` leaves out connectors that need not be woken.
 */
export async function reconnectPatiently(config: Config, skip: (connector: Connector) => boolean = () => false): Promise<void> {
  const asked = new Map<string, Connector>();
  const patient = config.connectors.filter((connector) => !skip(connector)).map((connector): Connector => {
    asked.set(connector.uid, connector);
    return {
      ...connector,
      getProvider: (parameters) => within(connector.getProvider(parameters), RECONNECT_PATIENCE_MS, () => undefined),
      isAuthorized: () => within(connector.isAuthorized(), RECONNECT_PATIENCE_MS, () => false),
      connect: ((parameters) => within(connector.connect(parameters), RECONNECT_PATIENCE_MS, () => {
        throw new Error('The wallet did not answer.');
      })) as Connector['connect'],
    };
  });

  if (patient.length === 0) {
    // (An empty list would make wagmi fall back to asking every connector.)
    config.setState((x) => ({ ...x, connections: new Map(), current: null, status: 'disconnected' }));
    return;
  }
  await reconnect(config, { connectors: patient });

  // The time-limited stand-ins were for this pass only: hand wagmi the real connectors back.
  if (![...config.state.connections.values()].some(({ connector }) => asked.get(connector.uid) !== connector)) return;
  config.setState((x) => ({
    ...x,
    connections: new Map([...x.connections].map(([uid, connection]) => [uid, { ...connection, connector: asked.get(uid) ?? connection.connector }])),
  }));
}

/**
 * Disconnects EVERY connected wallet and brings the connect buttons back, whatever the wallets do.
 *
 * With two extensions that both remember this site, wagmi restores both, and its own disconnect
 * only drops the one in use and falls over to the other: the page stays "connected". A wallet
 * that does not answer the goodbye (a WalletConnect session on an unreachable relay) must not
 * hold the page either, so each one gets a few seconds and then the page lets go by itself.
 */
export async function disconnectAll(config: Config): Promise<void> {
  const connectors = [...config.state.connections.values()].map(({ connector }) => connector);
  for (const connector of connectors) {
    await within(disconnect(config, { connector }).catch(() => undefined), RECONNECT_PATIENCE_MS, () => undefined);
  }
  if (config.state.connections.size === 0 && config.state.status === 'disconnected') return;
  config.setState((x) => ({ ...x, connections: new Map(), current: null, status: 'disconnected' }));
}
