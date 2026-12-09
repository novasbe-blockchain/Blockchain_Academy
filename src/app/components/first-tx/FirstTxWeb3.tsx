/**
 * The wallet-connected half of the "Your First Transaction" wizard (steps 3-5).
 *
 * Loaded with React.lazy from FirstTransactionWizard.tsx, so wagmi, viem and RainbowKit
 * (and RainbowKit's stylesheet) are only downloaded when a student opens step 3.
 * All network and contract settings come from ./config; the chain, the ABI and the hashing
 * are shared with the read-only board through ./registry.
 */
import '@rainbow-me/rainbowkit/styles.css';
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { RainbowKitProvider, connectorsForWallets, darkTheme, lightTheme, useConnectModal } from '@rainbow-me/rainbowkit';
import { injectedWallet, rabbyWallet, walletConnectWallet, zerionWallet } from '@rainbow-me/rainbowkit/wallets';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Cuer } from 'cuer';
import {
  WagmiProvider, createConfig, fallback, http, useAccount, useAccountEffect, useBalance, useConfig, useConnect,
  useConnectors, useReadContract, useWaitForTransactionReceipt, useWriteContract, type Connector,
} from 'wagmi';
import {
  BaseError, InsufficientFundsError, UserRejectedRequestError, formatEther, type Address, type Hex,
} from 'viem';
import {
  ArrowRight, BadgeCheck, Check, ChevronDown, ChevronRight, Copy, Droplets, Eye, Hash, Info, Loader2, Network, Plug,
  QrCode, RefreshCw, Send, Smartphone, TriangleAlert, Unplug, Users, Wallet, X, type LucideIcon,
} from 'lucide-react';
import i18n from '../../../i18n/config';
import {
  APP_METADATA, CHAIN, CONTRACT_ADDRESS, CONTRACT_READY, HASH_IDENTIFIER, MAX_ID_LENGTH, WALLETCONNECT_PROJECT_ID,
  WALLETCONNECT_READY, WALLET_LINKS, explorerAddressUrl, explorerTxUrl,
} from './config';
import { abi, chain, toPayload } from './registry';
import {
  SwitchFailure, readChainId, readRelaySession, switchToChain, type RelaySession, type WalletProvider,
} from './switchNetwork';
import {
  AMBER, GREEN, INDIGO, NS, OutLink, PanelMessage, RED, SKY, VIOLET, WALLET_ICONS, shorten, type WizardStatus,
} from './ui';
import { useQrConnection, type QrConnection } from './useQrConnection';
import { disconnectAll, hasProviderFlag, readInjectedProvider, reconnectPatiently } from './walletGuards';

// ─── One wagmi setup for the whole page (module scope: created once) ────────

if (!WALLETCONNECT_READY) {
  console.warn('[first-transaction] WalletConnect is not configured: the QR-code connection is off. Set a Reown project id in src/app/components/first-tx/config.ts, or build with VITE_WALLETCONNECT_PROJECT_ID=<id>.');
}

// Group titles are read once, in the language the page had when this file loaded.
const groupName = (key: string) => i18n.t(`web3.walletGroups.${key}`, { ns: NS });

/** A phone or a tablet (an iPad calls itself a Mac, so its touch screen gives it away): no extensions there. */
const ON_TOUCH_DEVICE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  || (/Mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1);

/**
 * The main way in is a browser-extension wallet, and the connect step has its own buttons for
 * that (see `findBrowserWallet`): they talk to the extension directly, with no relay and no
 * QR code. The SECONDARY path, "On your phone instead?", is a WalletConnect QR code: on a laptop
 * the wizard draws it itself (see ./useQrConnection); on a phone or tablet RainbowKit's wallet
 * picker is opened, because there a code on the same screen is no use and the picker can hand
 * the pairing link to a wallet app. Two groups:
 *  - a wallet that lives in this browser (an extension on a laptop, or the wallet app's own
 *    browser on a phone). MetaMask, Zerion and any other installed extension announce
 *    themselves (EIP-6963) and are listed automatically, so only Rabby is named here.
 *  - a wallet on a phone, paired through the WalletConnect relay. MetaMask's own entry is left
 *    out on purpose, because it brings a second SDK with a second relay connection; the
 *    MetaMask app scans the WalletConnect QR code like any other wallet.
 * Without a WalletConnect project id only the first group can work, so only that is offered.
 *
 * Each group is set up on its own. The browser group has to look at `window.ethereum`, which a
 * broken extension can make throw; if it does, that group is dropped and WalletConnect (which
 * looks at nothing in the browser) still works, as do the wallets that announce themselves.
 */
const walletGroup = (name: string, wallets: Parameters<typeof connectorsForWallets>[0][number]['wallets']) => {
  try {
    return connectorsForWallets([{ groupName: name, wallets }], {
      appName: APP_METADATA.name,
      appDescription: APP_METADATA.description,
      // A local dev server gives its own address, so the wallet's domain check does not flag a mismatch.
      appUrl: import.meta.env.DEV ? window.location.origin : APP_METADATA.url,
      appIcon: APP_METADATA.icon,
      projectId: WALLETCONNECT_READY ? WALLETCONNECT_PROJECT_ID : 'not-configured',
    });
  } catch (error) {
    console.warn(`[first-transaction] wallet group "${name}" could not be set up`, error);
    return [];
  }
};

const walletPickerConnectors = [
  ...walletGroup(groupName('browser'), [rabbyWallet, injectedWallet]),
  ...(WALLETCONNECT_READY ? [...walletGroup(groupName('phone'), [walletConnectWallet]), ...walletGroup(groupName('phone'), [zerionWallet])] : []),
];

/**
 * RainbowKit registers WalletConnect twice: the connector that produces the pairing link (drawn
 * as a QR code), and a second one that opens WalletConnect's own window, which only the phone
 * picker uses. Each is a separate WalletConnect client with its own relay connection.
 */
const opensOwnWindow = (connector: object) => (
  (connector as { rkDetails?: { isWalletConnectModalConnector?: boolean } }).rkDetails?.isWalletConnectModalConnector === true
);

/** The WalletConnect connector whose pairing link the wizard draws as a QR code. */
const isQrConnector = (connector: Connector) => connector.type === 'walletConnect' && connector.id === 'walletConnect' && !opensOwnWindow(connector);

/** On a laptop the second client is never used, so it is never started: one client, one relay connection. */
const neverUsed = (connector: object) => !ON_TOUCH_DEVICE && opensOwnWindow(connector);

/**
 * Connecting must not depend on the network. RainbowKit always asks to connect "on Sepolia",
 * and wagmi's connectors then send the switch request as part of connecting and report ANY
 * failure of it as "the user rejected the connection". With a wallet that cannot switch (Rabby's
 * mobile app over WalletConnect) the first attempt failed although the wallet had approved it,
 * and only a reload showed the wallet as connected, on the wrong network.
 * So the network is left out of the connection here, and `useWalletNetwork` handles it
 * afterwards, where a refusal can be explained instead of being mistaken for a "no".
 */
const connectors = walletPickerConnectors.map((create): typeof create => (config) => {
  const connector = create(config);
  const connect = connector.connect;
  connector.connect = function connectOnAnyNetwork(parameters) {
    return connect.call(this, { ...parameters, chainId: undefined });
  } as typeof connect;
  // wagmi calls `setup` on every connector as soon as it exists, which starts its client.
  if (neverUsed(connector)) connector.setup = async () => {};
  return connector;
});

const wagmiConfig = createConfig({
  chains: [chain],
  connectors,
  transports: { [chain.id]: fallback(CHAIN.rpcUrls.map((url) => http(url))) },
});

const queryClient = new QueryClient();

const contract = { address: CONTRACT_ADDRESS as Address, abi, chainId: chain.id } as const;

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatBalance(value: bigint): string {
  const [whole, fraction = ''] = formatEther(value).split('.');
  const shown = fraction.slice(0, 4).replace(/0+$/, '');
  if (value > 0n && whole === '0' && !shown) return '< 0.0001';
  return shown ? `${whole}.${shown}` : whole;
}

function useDarkClass() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setDark(root.classList.contains('dark')));
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/** RainbowKit's wallet picker sits at z-index 2147483646; this is one above it. */
const ABOVE_WALLET_PICKER = 2147483647;

/** How long a WalletConnect pairing may stay silent. A relay that can be reached answers in about a second. */
const RELAY_PATIENCE_MS = 8_000;

/** The few parts of a WalletConnect client the wizard reaches into: its relay socket and its timer. */
type RelayClient = {
  heartbeat?: { stop?: () => void; init?: () => unknown };
  relayer?: { connected?: boolean; transportClose?: () => Promise<void> };
};
type RelayedProvider = { signer?: { client?: { core?: RelayClient } } };

/** Relay clients this page has put to rest, so that the next attempt can wake them. */
const resting = new Set<RelayClient>();

/**
 * Stops the WalletConnect clients from redialling a relay they cannot reach. Left alone, a
 * client keeps the unanswered pairing on its list and opens a new socket every few seconds
 * for as long as the page stays open, wallet picker closed or not, until the browser refuses
 * with "Insufficient resources". Closing the socket is not enough: the client's 5-second
 * heartbeat reopens it. So the heartbeat is paused too, and `wakeRelay` restarts it.
 * Every step is optional: on a client built differently this does nothing at all.
 */
async function restRelay(relayed: readonly Connector[], stillStalled: () => boolean) {
  const providers = await Promise.all(relayed.map((connector) => connector.getProvider().catch(() => undefined)));
  if (!stillStalled()) return;
  for (const provider of new Set(providers)) {
    const client = (provider as RelayedProvider | undefined)?.signer?.client?.core;
    const heartbeat = client?.heartbeat;
    // A client that did get through is left alone, and so is one already at rest.
    if (!client || !heartbeat?.stop || !heartbeat.init || client.relayer?.connected || resting.has(client)) continue;
    heartbeat.stop();
    resting.add(client);
    void client.relayer?.transportClose?.()?.catch(() => { /* already closed */ });
  }
}

function wakeRelay() {
  for (const client of resting) void client.heartbeat?.init?.();
  resting.clear();
}

/**
 * True while a WalletConnect attempt is going unanswered: the relay has not sent the pairing
 * link, so there is no QR code to draw. RainbowKit shows nothing at all in that case (a
 * blocked network just leaves its window idle), so the wizard watches for it, says so, and
 * stops the client from redialling in the background.
 */
function useRelayStalled(): boolean {
  const connectors = useConnectors();
  const { isConnected } = useAccount();
  const [stalled, setStalled] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    // Every WalletConnect-backed wallet is watched: wallets set up alike share one relay
    // client, and the pairing link is announced on whichever of them asked first.
    const relayed = connectors.filter((connector) => connector.type === 'walletConnect');
    let attempt = 0;
    const onMessage = ({ type }: { type: string }) => {
      if (type !== 'connecting' && type !== 'display_uri') return;
      window.clearTimeout(timer.current);
      setStalled(false);
      // 'display_uri' is the relay's answer and closes the attempt; 'connecting' opens one.
      if (type !== 'connecting') return;
      wakeRelay();
      const current = ++attempt;
      timer.current = window.setTimeout(() => {
        setStalled(true);
        void restRelay(relayed, () => current === attempt);
      }, RELAY_PATIENCE_MS);
    };
    for (const connector of relayed) connector.emitter.on('message', onMessage);
    return () => {
      window.clearTimeout(timer.current);
      for (const connector of relayed) connector.emitter.off('message', onMessage);
    };
  }, [connectors]);

  // Connected after all (a slow relay, or another wallet): nothing left to warn about.
  useEffect(() => {
    if (!isConnected) return;
    window.clearTimeout(timer.current);
    setStalled(false);
  }, [isConnected]);

  return stalled && !isConnected;
}

// ─── Wallets that live in this browser (the main way in) ────────────────────

type BrowserWallet = (typeof WALLET_LINKS)[number];

/** True for a connector that a wallet announced itself (EIP-6963), as opposed to one RainbowKit set up. */
const isAnnounced = (connector: Connector) => connector.type === 'injected' && !('rkDetails' in connector);

/**
 * The plain `window.ethereum` of a browser whose wallet does not announce itself. Only ever read,
 * and read through ./walletGuards: with two extensions fighting over it, it may be a getter that
 * throws, and that must not reach the page.
 */
const legacyProvider = readInjectedProvider;

/**
 * The connector for one browser-extension wallet, or undefined when it is not in this browser.
 * Extensions announce themselves and wagmi lists each one under its announced name, so the
 * right wallet is reached even with two installed side by side. Only a browser where nothing
 * announces itself falls back to the markers on `window.ethereum`.
 */
function findBrowserWallet(connectors: readonly Connector[], wallet: BrowserWallet): Connector | undefined {
  const announced = connectors.filter(isAnnounced);
  if (announced.length > 0) return announced.find(({ id }) => id === wallet.rdns || id.startsWith(`${wallet.rdns}.`));
  const ethereum = legacyProvider();
  // Rabby may set MetaMask's marker as well, so Rabby's own marker decides.
  const isRabby = hasProviderFlag(ethereum, 'isRabby');
  const present = wallet.flag === 'isRabby' ? isRabby : hasProviderFlag(ethereum, 'isMetaMask') && !isRabby;
  return present ? connectors.find(({ id }) => id === 'injected') : undefined;
}

/** Any other wallet in this browser: another extension, or the browser inside a wallet app. */
function findOtherWallets(connectors: readonly Connector[], known: readonly (Connector | undefined)[]): Connector[] {
  const announced = connectors.filter((connector) => isAnnounced(connector) && !known.includes(connector));
  if (announced.length > 0 || known.some(Boolean) || !legacyProvider()) return announced;
  return connectors.filter(({ id }) => id === 'injected');
}

// ─── The wallet's network: keeping track of it, and moving it to Sepolia ─────

/** How long a WalletConnect wallet may leave a request unanswered while this page is on screen. */
const RELAY_ANSWER_MS = 60_000;

/**
 * Watches the network of the connected wallet and switches it to Sepolia on request.
 *
 * wagmi follows the wallet's `chainChanged` event, but that event can be missed: the page sits
 * in the background while the student is in the wallet app, and some wallets switch without
 * announcing it. So the wallet is asked again whenever the page comes back into view, and its
 * `chainChanged` is listened to here as well. Either way the answer goes into wagmi's state, and
 * the "wrong network" row clears itself as soon as the wallet really is on Sepolia.
 */
function useWalletNetwork(connector: Connector | undefined, walletChainId: number | undefined) {
  // Undefined until the wallet's provider is at hand; `relay` is set for a WalletConnect session only.
  const [link, setLink] = useState<{ relay?: RelaySession }>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SwitchFailure>();
  const known = useRef(walletChainId);
  known.current = walletChainId;
  // While wagmi restores a saved connection, `connector` is a stub without methods: wait for the real one.
  const wallet = typeof connector?.getProvider === 'function' ? connector : undefined;

  useEffect(() => {
    setLink(undefined);
    setFailure(undefined);
    if (!wallet) return;
    let live = true;
    let provider: WalletProvider | undefined;
    const report = (chainId: number | undefined) => {
      if (live && chainId !== undefined && Number.isFinite(chainId) && chainId !== known.current) wallet.emitter.emit('change', { chainId });
    };
    const recheck = async () => {
      if (!live || !provider || document.visibilityState === 'hidden') return;
      setLink({ relay: readRelaySession(provider) });
      report(await readChainId(provider));
    };
    const onChainChanged = (value: unknown) => {
      report(Number(value));
      if (live) setLink({ relay: readRelaySession(provider) });
    };
    wallet.getProvider().then((found) => {
      if (!live || !found) return;
      provider = found as WalletProvider;
      provider.on?.('chainChanged', onChainChanged);
      void recheck();
    }).catch(() => { /* no provider: nothing to watch */ });
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    window.addEventListener('pageshow', recheck);
    return () => {
      live = false;
      provider?.removeListener?.('chainChanged', onChainChanged);
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
      window.removeEventListener('pageshow', recheck);
    };
  }, [wallet]);

  // On Sepolia after all (switched in the wallet itself, or a late answer): nothing left to explain.
  useEffect(() => {
    if (walletChainId === chain.id) setFailure(undefined);
  }, [walletChainId]);

  const switchNetwork = useCallback(async () => {
    if (!wallet) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const provider = (await wallet.getProvider()) as WalletProvider;
      await switchToChain(provider, wallet.type === 'walletConnect' ? RELAY_ANSWER_MS : 0);
      // The wallet itself now reports Sepolia: tell wagmi, in case no `chainChanged` was sent.
      wallet.emitter.emit('change', { chainId: chain.id });
    } catch (err) {
      setFailure(err instanceof SwitchFailure ? err : new SwitchFailure('refused', err));
    } finally {
      setBusy(false);
    }
  }, [wallet]);

  return { link, relay: link?.relay, busy, failure, switchNetwork };
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

function describeError(err: unknown, t: Translate): string {
  const message = err instanceof BaseError ? err.shortMessage : String((err as Error)?.message ?? err);
  const rejected = err instanceof BaseError && err.walk((e) => e instanceof UserRejectedRequestError);
  if (rejected || /user rejected|user denied|rejected the request|cancell?ed/i.test(message)) return t('web3.errors.rejected');
  const broke = err instanceof BaseError && err.walk((e) => e instanceof InsufficientFundsError);
  if (broke || /insufficient funds/i.test(message)) return t('web3.errors.noFunds');
  return t('web3.errors.generic', { message });
}

// ─── Small building blocks ──────────────────────────────────────────────────

function Row({ Icon, color, label, done, children }: { Icon: LucideIcon; color: string; label: string; done: boolean; children: ReactNode }) {
  return (
    <div className="rounded-xl border bg-card p-3 flex items-start gap-3" style={{ borderColor: done ? GREEN + '77' : 'var(--border)' }}>
      <span className="size-9 rounded-lg shrink-0 flex items-center justify-center" style={{ backgroundColor: (done ? GREEN : color) + '1c' }}>
        {done ? <Check className="size-5" style={{ color: GREEN }} strokeWidth={3} /> : <Icon className="size-5" style={{ color }} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{label}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-foreground">{children}</div>
      </div>
    </div>
  );
}

function ActionButton({ onClick, color, disabled, busy, Icon, children, outline = false }: {
  onClick: () => void; color: string; disabled?: boolean; busy?: boolean; Icon?: LucideIcon; children: ReactNode; outline?: boolean;
}) {
  const Glyph = busy ? Loader2 : Icon;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-bold transition-opacity cursor-pointer hover:opacity-90 disabled:opacity-50 disabled:cursor-default ${outline ? 'border-2 bg-transparent' : 'text-white'}`}
      style={outline ? { borderColor: color, color } : { backgroundColor: color }}
    >
      {Glyph && <Glyph className={`size-4 shrink-0 ${busy ? 'animate-spin' : ''}`} />}
      {children}
    </button>
  );
}

/** The large "Connect Rabby" / "Connect MetaMask" button of the connect step. */
function WalletButton({ icon, title, hint, busy, disabled, onClick }: {
  icon?: string; title: string; hint: string; busy: boolean; disabled: boolean; onClick: () => void;
}) {
  const Glyph = busy ? Loader2 : ChevronRight;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-3 px-3.5 py-3 rounded-xl text-left text-white transition-opacity cursor-pointer hover:opacity-90 disabled:opacity-60 disabled:cursor-default min-w-0"
      style={{ backgroundColor: VIOLET }}
    >
      {icon
        ? <img src={icon} alt="" className="size-10 rounded-lg shrink-0 bg-white" />
        : <span className="size-10 rounded-lg shrink-0 flex items-center justify-center bg-white/20"><Wallet className="size-5" /></span>}
      <span className="min-w-0 flex-1">
        <span className="block font-black text-base leading-tight">{title}</span>
        <span className="block text-[11px] font-bold leading-tight opacity-90 mt-0.5">{hint}</span>
      </span>
      <Glyph className={`size-5 shrink-0 ${busy ? 'animate-spin' : ''}`} />
    </button>
  );
}

function Notice({ Icon, color, children }: { Icon: LucideIcon; color: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 p-2.5 rounded-xl border text-xs leading-snug text-foreground" style={{ borderColor: color + '66', backgroundColor: color + '12' }}>
      <Icon className="size-4 shrink-0 mt-0.5" style={{ color }} />
      <span className="min-w-0">{children}</span>
    </div>
  );
}

function CopyButton({ value }: { value: string }) {
  const { t } = useTranslation(NS);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* Clipboard is unavailable on plain-HTTP pages; the value stays selectable. */
    }
  };
  return (
    <button type="button" onClick={copy} className="inline-flex items-center gap-1 text-xs font-bold text-muted-foreground hover:text-foreground transition-colors cursor-pointer">
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}{copied ? t('web3.copied') : t('web3.copy')}
    </button>
  );
}

/**
 * The WalletConnect QR code in the wizard's own window (laptop path, see ./useQrConnection).
 * It opens the moment the button is pressed and always says where things stand: starting, the
 * code, the relay not answering (`stalled`), or the failure. Drawn above the whole page, so a
 * slide that is zoomed to fit a short screen cannot clip it.
 */
function QrWindow({ qr, stalled }: { qr: QrConnection; stalled: boolean }) {
  const { t } = useTranslation(NS);
  const { open, phase, hide, retry } = qr;
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) closeButton.current?.focus();
  }, [open]);
  if (!open) return null;

  const failure = phase.name === 'failed' ? phase : undefined;
  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center p-4 bg-black/50"
      style={{ zIndex: ABOVE_WALLET_PICKER - 1 }}
      onClick={hide}
      // Keys pressed in the window stay in it: the arrow keys would otherwise turn the slide behind.
      onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') hide(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="first-tx-qr-title"
        data-qr-phase={phase.name}
        className="w-full max-w-sm max-h-full overflow-y-auto rounded-2xl border border-border bg-card p-4 shadow-xl flex flex-col gap-3 text-foreground"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <QrCode className="size-5 shrink-0" style={{ color: VIOLET }} />
          <h3 id="first-tx-qr-title" className="min-w-0 flex-1 font-black text-base leading-tight">{t('web3.qr.title')}</h3>
          <button ref={closeButton} type="button" onClick={hide} aria-label={t('web3.qr.close')} title={t('web3.qr.close')} className="size-8 shrink-0 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer">
            <X className="size-4" />
          </button>
        </div>

        {phase.name === 'code' && (
          <>
            {/* Always black on white, in dark mode too: that is what phone cameras read best. */}
            <div className="self-center rounded-xl bg-white p-3 text-black" data-qr-code>
              <Cuer value={phase.uri} size={248} color="#000000" />
            </div>
            <p className="text-xs text-muted-foreground leading-snug">{t('web3.qr.steps')}</p>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground leading-snug">
              <span>{t('web3.qr.link')}</span>
              <CopyButton value={phase.uri} />
            </div>
          </>
        )}

        {(phase.name === 'starting' || phase.name === 'idle') && !stalled && (
          <div role="status" className="flex flex-col items-center gap-2.5 py-8 text-center">
            <Loader2 className="size-7 animate-spin" style={{ color: VIOLET }} />
            <p className="text-sm text-muted-foreground leading-snug">{t('web3.qr.starting')}</p>
          </div>
        )}

        {failure && (
          <div role="alert" className="flex flex-col gap-1.5">
            <Notice Icon={TriangleAlert} color={RED}>{t(`web3.qr.failed.${failure.why}`)}</Notice>
            {failure.detail && <span className="text-[10px] text-muted-foreground break-words">{t('web3.qr.detail', { message: failure.detail })}</span>}
          </div>
        )}
        {stalled && !failure && <div role="alert"><Notice Icon={TriangleAlert} color={AMBER}>{t('web3.relayStalled')}</Notice></div>}

        {(failure || stalled) && (
          <div className="flex flex-wrap items-center gap-2">
            {failure?.why === 'start'
              ? <ActionButton onClick={() => window.location.reload()} color={VIOLET} Icon={RefreshCw}>{t('web3.qr.reload')}</ActionButton>
              : <ActionButton onClick={retry} color={VIOLET} Icon={RefreshCw}>{t('web3.qr.retry')}</ActionButton>}
            <ActionButton onClick={hide} color={VIOLET} outline>{t('web3.qr.close')}</ActionButton>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** Why the wallet is not on Sepolia; each one has its own two sentences under `web3.switchHelp`. */
type SwitchHelpReason = 'rabby' | 'relay' | 'wallet' | 'silent';

/** What to type into a wallet's "add network" form, in the order wallets ask for it. */
const NETWORK_DETAILS = [
  { key: 'name', value: CHAIN.name },
  { key: 'chainId', value: String(CHAIN.id) },
  { key: 'rpc', value: CHAIN.publicRpcUrls[0] },
  { key: 'symbol', value: CHAIN.nativeCurrency.symbol },
  { key: 'explorer', value: CHAIN.explorerUrl },
] as const;

/**
 * Shown when the wallet would not switch: what happened, what to do instead, and the network
 * details to add Sepolia by hand. Over WalletConnect the wallet shares its networks when it
 * connects, so a network added afterwards only counts after disconnecting and connecting again.
 */
function SwitchHelp({ reason, detail, onDisconnect }: { reason: SwitchHelpReason; detail?: string; onDisconnect?: () => void }) {
  const { t } = useTranslation(NS);
  return (
    <div role="status" className="basis-full flex flex-col gap-2 p-2.5 rounded-xl border text-xs leading-snug text-foreground" style={{ borderColor: AMBER + '66', backgroundColor: AMBER + '12' }}>
      <div className="flex items-start gap-2">
        <TriangleAlert className="size-4 shrink-0 mt-0.5" style={{ color: AMBER }} />
        <span className="min-w-0"><span className="font-bold">{t(`web3.switchHelp.${reason}.what`)}</span>{' '}{t(`web3.switchHelp.${reason}.next`)}</span>
      </div>
      {onDisconnect && (
        <div><ActionButton onClick={onDisconnect} color={VIOLET} outline Icon={Unplug}>{t('web3.switchHelp.disconnect')}</ActionButton></div>
      )}
      <div className="rounded-lg border border-border bg-card px-2.5 py-2">
        <div className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{t('web3.switchHelp.detailsHeading')}</div>
        <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2.5 gap-y-1">
          {NETWORK_DETAILS.map(({ key, value }) => (
            <div key={key} className="contents">
              <dt className="text-muted-foreground">{t(`web3.switchHelp.${key}`)}</dt>
              <dd className="font-mono font-bold break-all select-all">{value}</dd>
              <CopyButton value={value} />
            </div>
          ))}
        </dl>
      </div>
      {detail && <span className="text-[10px] text-muted-foreground break-words">{t('web3.switchHelp.walletSaid', { message: detail })}</span>}
    </div>
  );
}

// ─── The three live panels ──────────────────────────────────────────────────

interface PanelsProps {
  step: number;
  goTo: (step: number) => void;
  onStatus: (status: WizardStatus) => void;
}

function Panels({ step, goTo, onStatus }: PanelsProps) {
  const { t } = useTranslation(NS);
  const config = useConfig();
  const { openConnectModal, connectModalOpen } = useConnectModal();
  const relayStalled = useRelayStalled();
  const { address, isConnected, chainId: walletChainId, connector: activeConnector } = useAccount();
  const onChain = isConnected && walletChainId === chain.id;

  // The main way in: the wallet extension in this browser, asked directly (no relay, no QR code).
  const connectors = useConnectors();
  const connecting = useConnect();
  const [asked, setAsked] = useState<string>();
  const [missing, setMissing] = useState<BrowserWallet>();
  const browserWallets = WALLET_LINKS.map((wallet) => ({ wallet, connector: findBrowserWallet(connectors, wallet) }));
  const otherWallets = findOtherWallets(connectors, browserWallets.map(({ connector }) => connector));
  const connectWith = (connector: Connector) => {
    setMissing(undefined);
    setAsked(connector.uid);
    // No network is asked for here: the move to Sepolia follows right after (see `justConnected`).
    connecting.connect({ connector });
  };
  const waitingFor = connecting.isPending ? asked : undefined;

  // The secondary way in, a phone wallet over WalletConnect. On a laptop the wizard shows the QR
  // code itself; on a phone or tablet RainbowKit's picker opens, which can hand the link to an app.
  const qr = useQrConnection(useMemo(() => connectors.find(isQrConnector), [connectors]));
  const showQr = () => (ON_TOUCH_DEVICE && openConnectModal ? openConnectModal() : qr.show());

  const network = useWalletNetwork(isConnected ? activeConnector : undefined, walletChainId);
  // Lets go of every connected wallet at once (two extensions can both be connected), see ./walletGuards.
  const disconnect = useCallback(() => { void disconnectAll(config); }, [config]);
  const relayed = !!network.relay;
  // Known before any button is pressed: Rabby's mobile app shares no test network over WalletConnect.
  const rabbyRelay = relayed && !network.relay?.hasChain && /rabby/i.test(network.relay?.walletName ?? '');
  const problem = network.failure?.problem;
  const switchHelp: SwitchHelpReason | undefined = onChain ? undefined
    : rabbyRelay ? 'rabby'
    : problem === 'silent' ? 'silent'
    : problem === 'refused' ? (relayed ? 'relay' : 'wallet')
    : undefined;

  // Right after a fresh connection, ask for Sepolia without waiting for the button: it saves most
  // students the "Switch" row. Not on a restored connection (no pop-up on page load), and not
  // over WalletConnect when the wallet left Sepolia out: that request has to open the wallet
  // app, which a phone browser only allows from a tap, so there the button does it.
  const justConnected = useRef(false);
  useAccountEffect({ onConnect: ({ isReconnected }) => { justConnected.current = !isReconnected; } });
  const { link, switchNetwork } = network;
  useEffect(() => {
    if (!justConnected.current || !link) return;
    justConnected.current = false;
    if (!onChain && (!link.relay || link.relay.hasChain)) void switchNetwork();
  }, [link, onChain, switchNetwork]);
  const balance = useBalance({ address, chainId: chain.id, query: { enabled: !!address, refetchInterval: 15_000 } });
  // Live reads straight from the contract. `count` keeps refreshing so the class total ticks up as classmates register.
  const count = useReadContract({ ...contract, functionName: 'count', query: { enabled: CONTRACT_READY, refetchInterval: 12_000 } });
  const myId = useReadContract({ ...contract, functionName: 'idOf', args: address ? [address] : undefined, query: { enabled: CONTRACT_READY && !!address } });
  const myIndex = useReadContract({ ...contract, functionName: 'indexOf', args: address ? [address] : undefined, query: { enabled: CONTRACT_READY && !!address } });

  const [studentNumber, setStudentNumber] = useState('');
  const [txHash, setTxHash] = useState<Hex>();
  const [sentPayload, setSentPayload] = useState<string>();
  const [countBefore, setCountBefore] = useState<bigint>();
  const [error, setError] = useState<string>();
  const writer = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: txHash, chainId: chain.id });

  const payload = useMemo(() => toPayload(studentNumber), [studentNumber]);
  const tooLong = payload.length > MAX_ID_LENGTH;
  const signing = writer.isPending;
  const mining = !!txHash && receipt.isLoading;
  const confirmed = receipt.data?.status === 'success';
  const reverted = receipt.data?.status === 'reverted';
  const funds = balance.data?.value;
  const countNow = count.data as bigint | undefined;
  const storedId = (myId.data as string | undefined) || undefined;
  const storedIndex = myIndex.data as bigint | undefined;

  // A different wallet means a different story: forget the previous wallet's transaction.
  useEffect(() => {
    setTxHash(undefined);
    setSentPayload(undefined);
    setCountBefore(undefined);
    setError(undefined);
  }, [address]);

  // Once the transaction is mined, read the contract again and show the result.
  const celebrated = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!confirmed || !txHash || celebrated.current === txHash) return;
    celebrated.current = txHash;
    void count.refetch();
    void myId.refetch();
    void myIndex.refetch();
    void balance.refetch();
    goTo(4);
  }, [confirmed, txHash]); // eslint-disable-line react-hooks/exhaustive-deps

  const balanceText = funds !== undefined ? `${formatBalance(funds)} ETH` : undefined;
  useEffect(() => {
    onStatus({
      address,
      onChain,
      balance: address ? balanceText : undefined,
      txHash: confirmed ? txHash : undefined,
      count: countNow !== undefined ? countNow.toString() : undefined,
    });
  }, [address, onChain, balanceText, confirmed, txHash, countNow, onStatus]);

  const send = async () => {
    if (!payload || tooLong || !CONTRACT_READY) return;
    setError(undefined);
    setTxHash(undefined);
    try {
      setCountBefore(countNow);
      const hash = await writer.writeContractAsync({ ...contract, functionName: 'register', args: [payload] });
      setSentPayload(payload);
      setTxHash(hash);
    } catch (err) {
      setError(describeError(err, t as Translate));
    }
  };

  // ── Step 3 · connect + network + balance ──
  if (step === 2) {
    return (
      <div className="flex-1 min-h-0 flex flex-col gap-2.5">
        {isConnected && address ? (
          <Row Icon={Wallet} color={VIOLET} label={t('web3.wallet')} done>
            <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full text-white" style={{ backgroundColor: GREEN }}>{t('web3.connected')}</span>
            <span className="font-mono font-bold break-all">{shorten(address, 10, 8)}</span>
            {/* Disconnects directly. RainbowKit's account window is not used: it refuses to open while the wallet is on another network. */}
            <button type="button" onClick={disconnect} className="text-xs font-bold underline underline-offset-2 text-muted-foreground hover:text-foreground cursor-pointer">{t('web3.manage')}</button>
          </Row>
        ) : (
          <>
            {/* Main call to action: the wallet extension in this browser */}
            <div className="rounded-xl border-2 bg-card p-3.5 flex flex-col gap-2.5" style={{ borderColor: VIOLET }}>
              <div>
                <div className="text-[10px] font-black uppercase tracking-widest" style={{ color: VIOLET }}>{t('web3.browserHeading')}</div>
                <p className="mt-0.5 text-sm font-bold text-foreground leading-snug">{t('web3.browserLead')}</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {browserWallets.map(({ wallet, connector }) => {
                  const busy = !!connector && waitingFor === connector.uid;
                  return (
                    <WalletButton
                      key={wallet.id}
                      icon={WALLET_ICONS[wallet.id]}
                      title={t('web3.connectWallet', { name: wallet.name })}
                      hint={busy ? t('web3.confirmInWallet') : connector ? t('web3.detected') : t('web3.extension')}
                      busy={busy}
                      disabled={connecting.isPending}
                      onClick={() => (connector ? connectWith(connector) : setMissing(wallet))}
                    />
                  );
                })}
              </div>
              {otherWallets.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{t('web3.otherWallets')}</span>
                  {otherWallets.map((connector) => (
                    <ActionButton key={connector.uid} onClick={() => connectWith(connector)} color={VIOLET} outline Icon={Plug} busy={waitingFor === connector.uid} disabled={connecting.isPending}>
                      {t('web3.connectWallet', { name: connector.id === 'injected' ? t('web3.browserWallet') : connector.name })}
                    </ActionButton>
                  ))}
                </div>
              )}
              {missing && (
                <Notice Icon={Info} color={AMBER}>
                  {t('web3.notInstalled', { name: missing.name })}{' '}
                  {ON_TOUCH_DEVICE && <>{t('web3.notInstalledTouch')}{' '}</>}
                  <OutLink href={missing.url} color={VIOLET}>{t('web3.install', { name: missing.name })}</OutLink>
                </Notice>
              )}
              {connecting.error && !connecting.isPending && <Notice Icon={TriangleAlert} color={RED}>{describeError(connecting.error, t as Translate)}</Notice>}
              {!missing && (
                <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground leading-snug">
                  <span>{t('web3.noExtension')}</span>
                  {WALLET_LINKS.map((wallet) => (
                    <OutLink key={wallet.id} href={wallet.url} color={VIOLET}>{t('web3.install', { name: wallet.name })}</OutLink>
                  ))}
                </p>
              )}
            </div>

            {/* Secondary, folded away: a phone wallet through the WalletConnect QR code */}
            <details open={!WALLETCONNECT_READY || undefined} className="group rounded-xl border border-border bg-card/60 text-xs">
              <summary className="flex items-center gap-2 px-3 py-2 cursor-pointer list-none [&::-webkit-details-marker]:hidden font-bold text-muted-foreground hover:text-foreground transition-colors">
                <Smartphone className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">{t('web3.phoneSummary')}</span>
                <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" />
              </summary>
              <div className="px-3 pb-3 flex flex-col items-start gap-2 text-muted-foreground leading-snug">
                {WALLETCONNECT_READY ? (
                  <>
                    <p>{t('web3.phoneBody')}</p>
                    <ActionButton onClick={showQr} color={VIOLET} outline Icon={QrCode}>{t('web3.phoneButton')}</ActionButton>
                  </>
                ) : (
                  // No project id in this build: say so, rather than offer a button that cannot work.
                  <div role="alert"><Notice Icon={TriangleAlert} color={AMBER}>{t('web3.noWalletConnect')}</Notice></div>
                )}
              </div>
            </details>
          </>
        )}

        <Row Icon={Network} color={VIOLET} label={t('web3.network')} done={onChain}>
          {!isConnected || onChain ? (
            <span className={onChain ? 'font-bold' : 'text-muted-foreground'}>{t('web3.onSepolia', { name: chain.name, id: chain.id })}</span>
          ) : (
            <>
              <span>{t('web3.wrongNetwork', { id: walletChainId ?? '?' })}</span>
              <ActionButton onClick={() => void network.switchNetwork()} color={VIOLET} busy={network.busy} Icon={Network} outline={rabbyRelay}>
                {network.busy ? t('web3.switching') : t('web3.switch', { name: chain.name })}
              </ActionButton>
              {!switchHelp && <span className="basis-full text-xs text-muted-foreground">{t('web3.switchHint')}</span>}
              {problem === 'rejected' && <span className="basis-full text-xs" style={{ color: RED }}>{t('web3.errors.rejected')}</span>}
              {switchHelp && (
                <SwitchHelp
                  reason={switchHelp}
                  detail={problem === 'refused' ? network.failure?.message : undefined}
                  onDisconnect={relayed ? disconnect : undefined}
                />
              )}
            </>
          )}
        </Row>

        <Row Icon={Droplets} color={SKY} label={t('web3.balance')} done={funds !== undefined && funds > 0n}>
          {funds === undefined ? (
            <span className="text-muted-foreground">—</span>
          ) : funds > 0n ? (
            <span className="font-bold">{t('web3.balanceValue', { amount: formatBalance(funds) })}</span>
          ) : (
            <>
              <span>{t('web3.noFunds')}</span>
              <ActionButton onClick={() => goTo(1)} color={SKY} outline Icon={Droplets}>{t('web3.toFaucets')}</ActionButton>
            </>
          )}
        </Row>

        <div className="mt-auto flex flex-col gap-2">
          {onChain && funds !== undefined && funds > 0n && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-40 flex-1"><Notice Icon={BadgeCheck} color={GREEN}>{t('web3.ready')}</Notice></div>
              <ActionButton onClick={() => goTo(3)} color={GREEN} Icon={ArrowRight}>{t('web3.continue')}</ActionButton>
            </div>
          )}
          {relayStalled && <Notice Icon={TriangleAlert} color={AMBER}>{t('web3.relayStalled')}</Notice>}
        </div>

        <QrWindow qr={qr} stalled={relayStalled} />

        {/* The wallet picker covers the page, so while it is open the same notice also floats above it. */}
        {relayStalled && connectModalOpen && createPortal(
          <div role="status" className="fixed inset-x-0 top-4 px-4 flex justify-center pointer-events-none" style={{ zIndex: ABOVE_WALLET_PICKER }}>
            <div className="max-w-md rounded-xl bg-card shadow-xl">
              <Notice Icon={TriangleAlert} color={AMBER}>{t('web3.relayStalled')}</Notice>
            </div>
          </div>,
          document.body,
        )}
      </div>
    );
  }

  // ── Step 4 · type the student number, hash it, send it ──
  if (step === 3) {
    return (
      <div className="flex-1 min-h-0 flex flex-col gap-2.5">
        {!CONTRACT_READY && <Notice Icon={Info} color={SKY}>{t('web3.contractPending')}</Notice>}
        {CONTRACT_READY && (
          <div className="text-xs">
            <OutLink href={explorerAddressUrl(CONTRACT_ADDRESS)} color={INDIGO}>{t('web3.viewContract')}</OutLink>
          </div>
        )}
        {!onChain && (
          <Notice Icon={Plug} color={VIOLET}>
            {t('web3.needConnect')}{' '}
            <button type="button" onClick={() => goTo(2)} className="text-xs font-bold underline underline-offset-2 cursor-pointer" style={{ color: VIOLET }}>{t('web3.goConnect')}</button>
          </Notice>
        )}

        <label className="block">
          <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{t('web3.studentNumber')}</span>
          <input
            type="text"
            value={studentNumber}
            onChange={(e) => setStudentNumber(e.target.value)}
            placeholder={t('web3.studentPlaceholder')}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={64}
            disabled={signing || mining}
            className="mt-1 w-full px-3 py-2 rounded-xl border-2 border-border bg-card text-base font-mono text-foreground outline-none focus:border-[#f59e0b] disabled:opacity-60"
          />
        </label>

        <div className="rounded-xl border border-border bg-card p-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Hash className="size-4 shrink-0" style={{ color: AMBER }} />
            <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{t('web3.willSend')}</span>
            <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full" style={{ backgroundColor: AMBER + '22', color: AMBER }}>
              {HASH_IDENTIFIER ? t('web3.hashTag') : t('web3.rawTag')}
            </span>
          </div>
          <div className={`mt-1.5 text-xs leading-snug break-all ${payload ? 'font-mono font-bold text-foreground' : 'text-muted-foreground'}`}>
            {payload || t('web3.emptyPreview')}
          </div>
        </div>

        <Notice Icon={Eye} color={AMBER}>{HASH_IDENTIFIER ? t('web3.privacy') : t('web3.privacyRaw')}</Notice>
        {tooLong && <Notice Icon={TriangleAlert} color={RED}>{t('web3.tooLong', { max: MAX_ID_LENGTH })}</Notice>}
        {onChain && storedId && !mining && <Notice Icon={Info} color={SKY}>{t('web3.alreadyRegistered')}</Notice>}

        <div className="mt-auto flex flex-col gap-2">
          {error && <Notice Icon={TriangleAlert} color={RED}>{error}</Notice>}
          {reverted && <Notice Icon={TriangleAlert} color={RED}>{t('web3.reverted')}</Notice>}
          {mining && txHash && (
            <Notice Icon={Loader2} color={AMBER}>
              {t('web3.mining')}{' '}
              <OutLink href={explorerTxUrl(txHash)} color={AMBER}>{shorten(txHash, 10, 8)}</OutLink>
            </Notice>
          )}
          <ActionButton
            onClick={send}
            color={AMBER}
            Icon={Send}
            busy={signing || mining}
            disabled={!onChain || !CONTRACT_READY || !payload || tooLong}
          >
            {signing ? t('web3.confirmInWallet') : t('web3.send')}
          </ActionButton>
        </div>
      </div>
    );
  }

  // ── Step 5 · the receipt, the new count, your entry read back from the chain ──
  if (step === 4) {
    if (!confirmed && !storedId) {
      return (
        <PanelMessage Icon={Send} text={t('web3.noTxYet')} color={AMBER}>
          <ActionButton onClick={() => goTo(3)} color={AMBER} outline>{t('web3.goRegister')}</ActionButton>
        </PanelMessage>
      );
    }
    return (
      <div className="flex-1 min-h-0 flex flex-col gap-2.5">
        <div className="flex items-center gap-2.5">
          <span className="size-9 rounded-full shrink-0 flex items-center justify-center text-white" style={{ backgroundColor: GREEN }}>
            <BadgeCheck className="size-5" />
          </span>
          <span className="font-black text-lg text-foreground leading-tight">
            {confirmed && receipt.data ? t('web3.confirmed', { block: receipt.data.blockNumber.toString() }) : t('web3.registeredEarlier')}
          </span>
        </div>

        {confirmed && txHash && (
          <div className="rounded-xl border bg-card p-3" style={{ borderColor: GREEN + '77' }}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{t('web3.txHash')}</span>
              <span className="flex items-center gap-3">
                <CopyButton value={txHash} />
                <OutLink href={explorerTxUrl(txHash)} color={GREEN}>{t('web3.viewTx')}</OutLink>
              </span>
            </div>
            <div className="mt-1 text-xs font-mono font-bold text-foreground break-all select-all">{txHash}</div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] gap-2.5">
          <div className="rounded-xl border border-border bg-card p-3 flex flex-col">
            <div className="flex items-center gap-1.5">
              <Users className="size-4 shrink-0" style={{ color: GREEN }} />
              <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{t('web3.classCount')}</span>
            </div>
            <div className="mt-1 flex items-baseline gap-2 font-black text-foreground">
              {confirmed && countBefore !== undefined && countNow !== undefined && (
                <span className="text-xl text-muted-foreground">{countBefore.toString()} →</span>
              )}
              <span className="text-3xl" style={{ color: GREEN }}>{countNow !== undefined ? countNow.toString() : '…'}</span>
            </div>
            <div className="mt-auto text-[10px] text-muted-foreground leading-tight">
              {confirmed && countBefore !== undefined ? t('web3.countChange') : t('web3.countLive')}
            </div>
          </div>

          <div className="rounded-xl border border-border bg-card p-3 min-w-0">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{t('web3.yourEntry')}</span>
              {storedId && storedIndex !== undefined && (
                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full" style={{ backgroundColor: GREEN + '22', color: GREEN }}>
                  {t('web3.entryIndex', { n: (storedIndex + 1n).toString() })}
                </span>
              )}
            </div>
            {address && <div className="mt-1 text-xs font-mono text-muted-foreground break-all">{shorten(address, 10, 8)}</div>}
            <div className="mt-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">{t('web3.stored')}</div>
            <div className="text-xs font-mono font-bold text-foreground break-all">{storedId ?? '…'}</div>
            {storedId && sentPayload === storedId && HASH_IDENTIFIER && (
              <div className="mt-1.5 flex items-center gap-1 text-xs font-bold" style={{ color: GREEN }}>
                <Check className="size-3.5 shrink-0" strokeWidth={3} />{t('web3.matches')}
              </div>
            )}
          </div>
        </div>

        <div className="mt-auto flex items-center justify-between gap-3 flex-wrap">
          <span className="text-xs text-muted-foreground">{t('web3.readBack')}</span>
          {CONTRACT_READY && <OutLink href={explorerAddressUrl(CONTRACT_ADDRESS)} color={INDIGO}>{t('web3.viewContract')}</OutLink>}
        </div>
      </div>
    );
  }

  return null;
}

// ─── Entry point: providers + panels ────────────────────────────────────────

type Web3Props = PanelsProps & { lang: string };

/** Carries the wizard's props past the providers, so that a new step does not re-render them. */
const Web3PropsContext = createContext<Web3Props | undefined>(undefined);

function ThemedPanels() {
  const { lang, ...panels } = useContext(Web3PropsContext) as Web3Props;
  const dark = useDarkClass();
  const theme = useMemo(() => {
    const options = { accentColor: INDIGO, accentColorForeground: '#ffffff', borderRadius: 'medium' } as const;
    return dark ? darkTheme(options) : lightTheme(options);
  }, [dark]);

  return (
    <RainbowKitProvider theme={theme} locale={lang === 'pt' ? 'pt-BR' : 'en-US'} initialChain={chain} modalSize="compact">
      <Panels {...panels} />
    </RainbowKitProvider>
  );
}

/**
 * Rendered ONCE (no props, memoised). That matters: in a browser app wagmi's provider starts
 * its "restore the saved connection" pass on every render of itself, and the wizard above
 * re-renders on each step and each time the class count ticks up, so every one of those used to
 * ask all the wallets again in the middle of whatever the student was doing.
 * Here wagmi's own pass is switched off and `reconnectPatiently` runs once instead, with a time
 * limit per wallet, so that an extension which never answers cannot freeze the page.
 */
const Web3Root = memo(function Web3Root() {
  useEffect(() => {
    void reconnectPatiently(wagmiConfig, neverUsed);
  }, []);

  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>
        <ThemedPanels />
      </QueryClientProvider>
    </WagmiProvider>
  );
});

export default function FirstTxWeb3(props: Web3Props) {
  return (
    <Web3PropsContext.Provider value={props}>
      <Web3Root />
    </Web3PropsContext.Provider>
  );
}
