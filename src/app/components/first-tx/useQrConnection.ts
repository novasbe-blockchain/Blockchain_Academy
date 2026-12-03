/**
 * The WalletConnect QR-code connection on a laptop, driven by the wizard itself.
 *
 * Why not RainbowKit's wallet picker: its "WalletConnect" entry only changes the screen once the
 * pairing link has arrived, and it has no failure path before that. The link is awaited without
 * a time limit, and a failed connection is only reported inside the QR view that the missing
 * link keeps closed. So whenever the link does not come (relay not answering, WalletConnect not
 * starting in this browser, the request failing) the picker stays exactly as it was: a button
 * that does nothing, with no message.
 *
 * Here the button opens the wizard's own window at once, and every stage is shown in it:
 * starting, the code, or what went wrong and what to do. It asks the WalletConnect connector
 * directly and reads nothing from `window.ethereum`, so no browser extension can be in the way.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAccount, useConfig, type Connector } from 'wagmi';
import { connect } from 'wagmi/actions';
import { within } from './walletGuards';

export type QrPhase =
  | { name: 'idle' }
  /** Asked, no pairing link yet. */
  | { name: 'starting' }
  /** The pairing link to draw as a QR code. */
  | { name: 'code'; uri: string }
  /**
   * 'start': WalletConnect itself did not start in this browser (only a reload can retry that);
   * 'declined': the wallet app said no; 'other': anything else. `detail` is the library's own message.
   */
  | { name: 'failed'; why: 'start' | 'declined' | 'other'; detail: string };

/** How long WalletConnect may take to start (its code is downloaded on first use). */
const START_PATIENCE_MS = 20_000;

/** The part of the WalletConnect provider this file listens to. */
interface PairingProvider {
  on(event: 'display_uri', listener: (uri: string) => void): unknown;
  removeListener(event: 'display_uri', listener: (uri: string) => void): unknown;
}

const messageOf = (error: unknown): string => {
  const { shortMessage, message } = (error ?? {}) as { shortMessage?: unknown; message?: unknown };
  return String(shortMessage || message || error || '').slice(0, 200);
};

export interface QrConnection {
  open: boolean;
  phase: QrPhase;
  /** Opens the window; starts an attempt unless one is already waiting to be scanned. */
  show: () => void;
  /** Closes the window. The code stays valid: scanning it later still connects. */
  hide: () => void;
  /** Throws the current attempt away and asks for a new code. */
  retry: () => void;
}

export function useQrConnection(connector: Connector | undefined): QrConnection {
  const config = useConfig();
  const { isConnected } = useAccount();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<QrPhase>({ name: 'idle' });
  // Only the latest attempt may change what is shown; an older one that answers late is ignored.
  const latest = useRef(0);
  const shown = useRef(false);
  const phaseName = useRef(phase.name);
  phaseName.current = phase.name;

  const start = useCallback(async (): Promise<void> => {
    const attempt = ++latest.current;
    const current = () => attempt === latest.current;
    const fail = (why: 'start' | 'declined' | 'other', error: unknown) => {
      if (current()) setPhase({ name: 'failed', why, detail: messageOf(error) });
    };
    setPhase({ name: 'starting' });

    let provider: PairingProvider | undefined;
    try {
      if (!connector) throw new Error('No WalletConnect connector was set up.');
      provider = await within(connector.getProvider() as Promise<PairingProvider | undefined>, START_PATIENCE_MS, () => {
        throw new Error(`WalletConnect did not start within ${START_PATIENCE_MS / 1000} s.`);
      });
      if (!provider) throw new Error('WalletConnect returned no provider.');
    } catch (error) {
      console.warn('[first-transaction] WalletConnect did not start', error);
      fail('start', error);
      return;
    }
    if (!current()) return;

    const onUri = (uri: string) => {
      if (current() && typeof uri === 'string' && uri) setPhase({ name: 'code', uri });
    };
    provider.on('display_uri', onUri);
    try {
      // Resolves once the wallet app has approved; the window then closes itself (see below).
      await connect(config, { connector: connector as Connector });
    } catch (error) {
      if (!current()) return;
      const detail = messageOf(error);
      if (/expired/i.test(detail)) {
        // An unscanned code lapses after five minutes: draw a fresh one while the window is open.
        if (shown.current) void start();
        else setPhase({ name: 'idle' });
      } else {
        console.warn('[first-transaction] WalletConnect connection failed', error);
        fail(/reject|denied|declined|cancell?ed|connection request reset/i.test(detail) ? 'declined' : 'other', error);
      }
    } finally {
      provider.removeListener('display_uri', onUri);
    }
  }, [config, connector]);

  // Connected, by this route or another: the attempt is over and the window has done its job.
  useEffect(() => {
    if (!isConnected) return;
    latest.current++;
    shown.current = false;
    setOpen(false);
    setPhase({ name: 'idle' });
  }, [isConnected]);

  const show = useCallback(() => {
    shown.current = true;
    setOpen(true);
    if (phaseName.current === 'idle' || phaseName.current === 'failed') void start();
  }, [start]);

  const hide = useCallback(() => {
    shown.current = false;
    setOpen(false);
  }, []);

  const retry = useCallback(() => { void start(); }, [start]);

  return { open, phase, show, hide, retry };
}
