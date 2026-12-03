/**
 * Moving a connected wallet onto the wizard's network (Sepolia), for every kind of connection.
 *
 * Plain logic with no React and no wallet library, so it can be exercised with a fake provider.
 * Like ./config, keep it free of non-erasable TypeScript.
 *
 * The order is the one EIP-3326 / EIP-3085 wallets expect:
 *   1. wallet_switchEthereumChain
 *   2. if the wallet does not know the network (error 4902, or any other refusal that is not
 *      the student saying no): wallet_addEthereumChain with the full parameters
 *   3. adding does not always switch, so ask for the switch once more and check the result.
 *
 * A WalletConnect session adds one twist. The wallet approves a list of networks and methods
 * when it connects, and the WalletConnect client only forwards what was approved: a method the
 * wallet left out is sent to a public RPC node instead, where it can only fail. So step 2 is
 * skipped when `wallet_addEthereumChain` was not approved, and the caller is told the wallet
 * refused, rather than reporting that node's error as if the student had declined.
 */
import { CHAIN } from './config';

/** Sepolia's chain ID the way wallets take it: 0xaa36a7. */
export const CHAIN_ID_HEX = `0x${CHAIN.id.toString(16)}`;

/** Everything a wallet needs to add the network (EIP-3085). */
export const ADD_CHAIN_PARAMETER = {
  chainId: CHAIN_ID_HEX,
  chainName: CHAIN.name,
  nativeCurrency: { ...CHAIN.nativeCurrency },
  rpcUrls: [...CHAIN.publicRpcUrls],
  blockExplorerUrls: [CHAIN.explorerUrl],
};

/** The part of a WalletConnect session this file reads. */
interface SessionNamespace { chains?: string[]; accounts?: string[]; methods?: string[] }

/** An EIP-1193 provider; a WalletConnect one also carries its `session`. */
export interface WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, listener: (value: unknown) => void): unknown;
  removeListener?(event: string, listener: (value: unknown) => void): unknown;
  session?: {
    namespaces?: Record<string, SessionNamespace | undefined>;
    peer?: { metadata?: { name?: string } };
  };
}

/** What the wallet agreed to when it connected through WalletConnect. */
export interface RelaySession {
  /** Sepolia is one of the networks the wallet shared with this page. */
  hasChain: boolean;
  /** The wallet accepts wallet_addEthereumChain on this connection. */
  canAdd: boolean;
  /** The wallet's own name, e.g. "Rabby Mobile". */
  walletName: string;
}

/** Reads the WalletConnect session; undefined for a wallet that lives in the browser. */
export function readRelaySession(provider: WalletProvider | undefined): RelaySession | undefined {
  const session = provider?.session;
  if (!session?.namespaces) return undefined;
  const wanted = `eip155:${CHAIN.id}`;
  let hasChain = false;
  let canAdd = false;
  for (const [key, namespace] of Object.entries(session.namespaces)) {
    if (!namespace || !key.startsWith('eip155')) continue;
    // A wallet may list the network under `chains`, name the namespace after it, or only show it in the accounts.
    if (key === wanted || namespace.chains?.includes(wanted) || namespace.accounts?.some((account) => account.startsWith(`${wanted}:`))) hasChain = true;
    if (namespace.methods?.includes('wallet_addEthereumChain')) canAdd = true;
  }
  return { hasChain, canAdd, walletName: session.peer?.metadata?.name ?? '' };
}

/**
 * Why the wallet is still on another network:
 *  - 'rejected': the student said no in the wallet;
 *  - 'silent': the wallet never answered;
 *  - 'refused': the wallet answered, and would neither switch nor add the network.
 */
export type SwitchProblem = 'rejected' | 'silent' | 'refused';

export class SwitchFailure extends Error {
  problem: SwitchProblem;

  constructor(problem: SwitchProblem, cause?: unknown) {
    super(messageOf(cause));
    this.name = 'SwitchFailure';
    this.problem = problem;
  }
}

/** The error itself plus whatever a wallet or a library wrapped inside it. */
function layers(err: unknown): Record<string, any>[] {
  const found: Record<string, any>[] = [];
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object' || found.includes(value) || found.length > 8) return;
    const layer = value as Record<string, any>;
    found.push(layer);
    visit(layer.cause);
    visit(layer.error);
    visit(layer.data?.originalError);
  };
  visit(err);
  return found;
}

function messageOf(err: unknown): string {
  if (typeof err === 'string') return err;
  for (const layer of layers(err)) {
    const message = layer.shortMessage ?? layer.message;
    if (typeof message === 'string' && message) return message;
  }
  return '';
}

const hasCode = (err: unknown, code: number) => layers(err).some((layer) => layer.code === code);

/** The student pressed "reject" (EIP-1193 code 4001; WalletConnect wallets often only say so in words). */
function isRejection(err: unknown): boolean {
  return hasCode(err, 4001) || /user (rejected|denied|disapproved|cancell?ed)|rejected (the|by) (request|user)/i.test(messageOf(err));
}

const NO_ANSWER = Symbol('no answer');
const TICK_MS = 500;

/**
 * Sends one request. With `patienceMs`, gives up when the wallet stays silent for that long,
 * counting only the time this page is on screen: while the student is over in the wallet app
 * the page is in the background, and the answer cannot arrive before they come back.
 */
function ask(provider: WalletProvider, method: string, params: unknown[], patienceMs: number): Promise<unknown> {
  const request = Promise.resolve().then(() => provider.request({ method, params }));
  if (!patienceMs) return request;
  let timer: ReturnType<typeof setInterval> | undefined;
  let left = patienceMs;
  const silence = new Promise<never>((_, reject) => {
    timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      left -= TICK_MS;
      if (left <= 0) reject(NO_ANSWER);
    }, TICK_MS);
  });
  // An answer that comes after we stopped waiting must not surface as an unhandled rejection.
  request.catch(() => undefined);
  return Promise.race([request, silence]).finally(() => clearInterval(timer));
}

/** The network the wallet is on right now, asked from the wallet itself. */
export async function readChainId(provider: WalletProvider): Promise<number | undefined> {
  try {
    const chainId = Number(await provider.request({ method: 'eth_chainId' }));
    return Number.isFinite(chainId) ? chainId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Puts the wallet on Sepolia, adding the network first when the wallet does not know it.
 * Resolves once the wallet itself reports Sepolia; otherwise throws a `SwitchFailure`.
 * `patienceMs` (WalletConnect only) bounds how long a silent wallet keeps the page waiting.
 */
export async function switchToChain(provider: WalletProvider, patienceMs = 0): Promise<void> {
  const onTarget = async () => (await readChainId(provider)) === CHAIN.id;
  const askToSwitch = () => ask(provider, 'wallet_switchEthereumChain', [{ chainId: CHAIN_ID_HEX }], patienceMs);
  /** A silent wallet and a "no" from the student end the attempt at once; anything else is a refusal. */
  const ended = (err: unknown) => (err === NO_ANSWER ? new SwitchFailure('silent') : isRejection(err) ? new SwitchFailure('rejected', err) : undefined);

  // 1 · Ask for the switch.
  let refusal: unknown;
  try {
    await askToSwitch();
    if (await onTarget()) return;
    refusal = new Error('The wallet answered, but stayed on another network.');
  } catch (err) {
    const over = ended(err);
    if (over) throw over;
    refusal = err;
  }

  // 2 · The wallet does not know the network, or will not use it: hand over the full details.
  const relay = readRelaySession(provider);
  if (relay && !relay.canAdd) throw new SwitchFailure('refused', refusal);
  try {
    await ask(provider, 'wallet_addEthereumChain', [ADD_CHAIN_PARAMETER], patienceMs);
  } catch (err) {
    // The first answer says more than the second ("unrecognized chain" rather than "method not found").
    throw ended(err) ?? new SwitchFailure('refused', refusal);
  }

  // 3 · Some wallets add the network and stay where they were: ask once more, then check.
  if (await onTarget()) return;
  try {
    await askToSwitch();
  } catch (err) {
    throw ended(err) ?? new SwitchFailure('refused', err);
  }
  if (!(await onTarget())) throw new SwitchFailure('refused', refusal);
}
