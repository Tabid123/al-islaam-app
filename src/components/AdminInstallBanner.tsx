import { useEffect, useRef, useState } from "react";
import { Download, Share, X } from "lucide-react";
import { isAdminHost } from "@/lib/adminHost";

// Admin PWA install banner (admin.alislaam.app only).
// Rules (Saabir): if not installed, show every entry for 10s; X closes it
// and it comes back after 24 hours; once installed, never show again.
const DISMISSED_KEY = "al-islaam-admin-install-dismissed-at";
const INSTALLED_KEY = "al-islaam-admin-installed";
const DAY_MS = 24 * 60 * 60 * 1000;
const SHOW_MS = 10 * 1000;

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

declare global {
  interface Window {
    __adminInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

const isInstalled = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (window.navigator as any).standalone === true ||
  localStorage.getItem(INSTALLED_KEY) === "true";

const isIOS = () =>
  /iphone|ipad|ipod/i.test(window.navigator.userAgent) ||
  (window.navigator.platform === "MacIntel" && window.navigator.maxTouchPoints > 1);

export default function AdminInstallBanner() {
  const [visible, setVisible] = useState(false);
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [ios, setIos] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!isAdminHost()) return;
    if (isInstalled()) return;
    const dismissedAt = Number(localStorage.getItem(DISMISSED_KEY) || 0);
    if (dismissedAt && Date.now() - dismissedAt < DAY_MS) return;

    setIos(isIOS());
    if (window.__adminInstallPrompt) setPromptEvent(window.__adminInstallPrompt);
    setVisible(true);
    // Auto-hide after 10s. This does NOT count as dismissal: next entry
    // shows it again (unless X was tapped or the app got installed).
    timer.current = window.setTimeout(() => setVisible(false), SHOW_MS);

    const onPrompt = (e: Event) => {
      e.preventDefault();
      window.__adminInstallPrompt = e as BeforeInstallPromptEvent;
      setPromptEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      localStorage.setItem(INSTALLED_KEY, "true");
      setVisible(false);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (!visible) return null;

  const close = () => {
    localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    setVisible(false);
  };

  const install = async () => {
    if (!promptEvent) return;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    window.__adminInstallPrompt = null;
    setPromptEvent(null);
    if (choice.outcome === "accepted") {
      localStorage.setItem(INSTALLED_KEY, "true");
      setVisible(false);
    }
  };

  return (
    <div className="fixed inset-x-3 bottom-3 z-[100] mx-auto max-w-md rounded-2xl border border-blue-500/60 bg-[#1e3a5f] p-4 text-white shadow-2xl sm:inset-x-auto sm:right-4 sm:mx-0 sm:w-[380px]">
      <button
        type="button"
        aria-label="Xir"
        onClick={close}
        className="absolute right-2 top-2 rounded-full p-1.5 text-white/80 hover:bg-white/10 hover:text-white"
      >
        <X className="h-5 w-5" />
      </button>
      <div className="flex items-center gap-3 pr-8">
        <img src="/images/al-islaam-logo.png?v=al-islaam-4" alt="" className="h-14 w-14 rounded-2xl" />
        <div>
          <p className="font-bold leading-tight">Al-Islaam Admin</p>
          <p className="text-sm text-white/70">App ahaan telefankaaga ugu dagso</p>
        </div>
      </div>
      {ios ? (
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-white/90">
          <li>
            Hoos <Share className="inline h-4 w-4 align-text-bottom" /> <b>Share</b> taabo
          </li>
          <li>
            <b>Add to Home Screen</b> dooro
          </li>
          <li>
            <b>Add</b> taabo — waa dhammaatay ✅
          </li>
        </ol>
      ) : promptEvent ? (
        <button
          type="button"
          onClick={install}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 font-bold text-white hover:bg-blue-500"
        >
          <Download className="h-5 w-5" /> App-ka Dagso
        </button>
      ) : (
        <p className="mt-3 text-sm text-white/90">
          Browser-ka menu-ga (⋮) ka dooro <b>Install app</b> / <b>Add to Home Screen</b>.
        </p>
      )}
    </div>
  );
}
