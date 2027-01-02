import React, { createContext, useContext, ReactNode, useState, useEffect, useRef } from 'react';

// Realtime connectivity (reference: Xirmo native registerDefaultNetworkCallback).
// Root cause of "online UI while offline / offline UI while online":
// navigator.onLine + online/offline events are unreliable in a Capacitor
// WebView, the old code pinged only once at startup, and handleOnline
// trusted the browser event without verifying real internet.
// Fix: (1) native Android pushes validated state via 'al-islaam-connectivity'
// (+ window.__AL_ISLAAM_ONLINE__), (2) browser 'online' is ping-verified,
// (3) periodic re-check while visible so state can never stick.
const PING_URLS = [
  'https://www.google.com/generate_204',
  'https://clients3.google.com/generate_204',
  'https://1.1.1.1/cdn-cgi/trace',
];

const pingServer = async (timeoutMs = 3000): Promise<boolean> => {
  for (const url of PING_URLS) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      await fetch(url, {
        method: 'HEAD',
        signal: controller.signal,
        cache: 'no-store',
        mode: 'no-cors',
      });
      clearTimeout(timeoutId);
      return true;
    } catch {
      continue;
    }
  }
  return false;
};

const nativeOnline = (): boolean | null => {
  const v = (window as any).__AL_ISLAAM_ONLINE__;
  return typeof v === 'boolean' ? v : null;
};

interface ConnectivityContextType {
  isReallyOnline: boolean | null;
  isChecking: boolean;
}

const ConnectivityContext = createContext<ConnectivityContextType | undefined>(undefined);

export const ConnectivityProvider = ({ children }: { children: ReactNode }) => {
  const [connectivity, setConnectivity] = useState<{ isReallyOnline: boolean | null; isChecking: boolean }>(() => {
    const native = nativeOnline();
    if (native !== null) return { isReallyOnline: native, isChecking: false };
    if (!navigator.onLine) return { isReallyOnline: false, isChecking: false };
    return { isReallyOnline: null, isChecking: true };
  });
  const stateRef = useRef<boolean | null>(connectivity.isReallyOnline);
  const checkingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    const apply = (online: boolean) => {
      if (cancelled) return;
      stateRef.current = online;
      setConnectivity((prev) =>
        prev.isReallyOnline === online && !prev.isChecking
          ? prev
          : { isReallyOnline: online, isChecking: false }
      );
      try { sessionStorage.setItem('connectivity_status', online ? 'true' : 'false'); } catch {}
    };

    // Ping-verify real internet (data ON + no internet must stay offline).
    const verify = async () => {
      const native = nativeOnline();
      if (native !== null) { apply(native); return; }
      if (!navigator.onLine) { apply(false); return; }
      if (checkingRef.current) return;
      checkingRef.current = true;
      try {
        apply(await pingServer(3000));
      } finally {
        checkingRef.current = false;
      }
    };

    // Native Android realtime push (Xirmo-style NetworkCallback in MainActivity)
    const handleNative = (e: Event) => {
      const online = (e as CustomEvent)?.detail?.online;
      if (typeof online === 'boolean') apply(online);
    };
    // Browser events: offline = immediate, online = verify first (never trust)
    const handleOnline = () => { void verify(); };
    const handleOffline = () => {
      if (nativeOnline() === true) return; // native validated truth wins
      apply(false);
    };
    const handleVisible = () => {
      if (document.visibilityState === 'visible') void verify();
    };

    window.addEventListener('al-islaam-connectivity', handleNative);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisible);
    window.addEventListener('focus', handleVisible);

    void verify();
    // Safety net: state can never stick longer than one interval.
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') void verify();
    }, 10000);

    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener('al-islaam-connectivity', handleNative);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisible);
      window.removeEventListener('focus', handleVisible);
    };
  }, []);

  return (
    <ConnectivityContext.Provider value={connectivity}>
      {children}
    </ConnectivityContext.Provider>
  );
};

export const useConnectivity = () => {
  const context = useContext(ConnectivityContext);
  if (!context) {
    throw new Error('useConnectivity must be used within ConnectivityProvider');
  }
  return context;
};
