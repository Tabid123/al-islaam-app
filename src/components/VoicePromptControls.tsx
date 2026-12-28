import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Volume2, VolumeX } from 'lucide-react';
import { isAdminHost } from '@/lib/adminHost';
import {
  VOICES,
  playVoiceSequence,
  stopVoice,
  replayLastVoice,
  isVoiceMuted,
  setVoiceMuted,
  onVoiceMuteChange,
} from '@/lib/voicePrompts';

/**
 * Route-aware voice prompts for the customer flow (header voice icon).
 * Plays the prompt(s) for the screen the customer just entered; stops on
 * navigation. Admin host / admin routes never get voice prompts.
 */
const VoicePromptControls = () => {
  const location = useLocation();

  const path = location.pathname;
  const state = (location.state || {}) as { providerName?: string; categoryName?: string };
  const providerName = state.providerName || '';
  const isCustomerRoute =
    !isAdminHost() &&
    !path.startsWith('/admin') &&
    !path.startsWith('/simple-admin');

  useEffect(() => {
    if (!isCustomerRoute) {
      stopVoice();
      return;
    }
    let sequence: string[] = [];
    let key = path;
    if (path === '/providers') {
      sequence = [VOICES.welcome, VOICES.providerSelection];
    } else if (path.startsWith('/categories/')) {
      sequence = [VOICES.categories];
      key = `${path}:${providerName}`;
    } else if (path.startsWith('/packages/')) {
      sequence = [
        providerName.toLowerCase().includes('hormuud')
          ? VOICES.packagesHormuud
          : VOICES.packages,
      ];
      key = `${path}:${providerName}`;
    } else if (path.startsWith('/payment/')) {
      sequence = [VOICES.paymentMethod];
      key = `${path}:${providerName}`;
    } else if (path === '/offline-mode') {
      sequence = [VOICES.offline];
    }
    if (sequence.length) {
      playVoiceSequence(sequence, key);
    } else if (path === '/') {
      // Phone entry screen: PhoneInput plays phone/otp prompts per step
      // (it only mounts after the splash, and only for unverified users).
      // Don't stopVoice here or it would kill that prompt; replay/mute stay.
    } else {
      stopVoice();
    }
    // Stop when leaving this screen so prompts never overlap the next page.
    return () => stopVoice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, providerName, isCustomerRoute]);

  // No floating bottom buttons: the single voice icon lives in the page
  // header (VoiceHeaderButton below). This component only plays prompts.
  return null;
};

/**
 * Single voice icon for the customer page header.
 * Tap = mute / unmute. Long-press = replay the current page prompt.
 */
export const VoiceHeaderButton = ({ className = '' }: { className?: string }) => {
  const [muted, setMuted] = useState(isVoiceMuted());
  const timer = useRef<number | null>(null);
  const longPressed = useRef(false);

  useEffect(() => onVoiceMuteChange(() => setMuted(isVoiceMuted())), []);

  const start = () => {
    longPressed.current = false;
    timer.current = window.setTimeout(() => {
      longPressed.current = true;
      if (!isVoiceMuted()) replayLastVoice();
    }, 600);
  };
  const cancel = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  };

  return (
    <button
      type="button"
      aria-label={muted ? 'Codka fur' : 'Codka xir'}
      title={muted ? 'Codka fur' : 'Codka xir — long-press: dib u dhageyso'}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (longPressed.current) { longPressed.current = false; return; }
        setVoiceMuted(!muted);
      }}
      className={`w-10 h-10 shrink-0 rounded-full bg-white/15 flex items-center justify-center hover:bg-white/25 active:scale-95 transition ${className}`}
    >
      {muted ? <VolumeX className="w-6 h-6 text-white" /> : <Volume2 className="w-6 h-6 text-white" />}
    </button>
  );
};

export default VoicePromptControls;
