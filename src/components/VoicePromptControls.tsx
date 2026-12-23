import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Volume2, VolumeX, RotateCcw } from 'lucide-react';
import { isAdminHost } from '@/lib/adminHost';
import {
  VOICES,
  playVoiceSequence,
  stopVoice,
  replayLastVoice,
  hasLastVoice,
  isVoiceMuted,
  setVoiceMuted,
  onVoiceMuteChange,
} from '@/lib/voicePrompts';

/**
 * Route-aware voice prompts for the customer flow + floating replay/mute.
 * Plays the prompt(s) for the screen the customer just entered; stops on
 * navigation. Admin host / admin routes never get voice prompts.
 */
const VoicePromptControls = () => {
  const location = useLocation();
  const [muted, setMuted] = useState(isVoiceMuted());
  const [canReplay, setCanReplay] = useState(false);

  useEffect(() => onVoiceMuteChange(() => setMuted(isVoiceMuted())), []);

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
      setCanReplay(false);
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
      setCanReplay(true);
    } else if (path === '/') {
      // Phone entry screen: PhoneInput plays phone/otp prompts per step
      // (it only mounts after the splash, and only for unverified users).
      // Don't stopVoice here or it would kill that prompt; replay/mute stay.
      setCanReplay(true);
    } else {
      stopVoice();
      setCanReplay(hasLastVoice());
    }
    // Stop when leaving this screen so prompts never overlap the next page.
    return () => stopVoice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, providerName, isCustomerRoute]);

  if (!isCustomerRoute) return null;

  return (
    <div className="fixed bottom-24 right-4 z-40 flex flex-col gap-2">
      {canReplay && !muted && (
        <button
          type="button"
          aria-label="Codka dib u dhageyso"
          onClick={replayLastVoice}
          className="w-11 h-11 rounded-full bg-white shadow-lg border border-gray-200 flex items-center justify-center text-green-700 active:scale-95 transition"
        >
          <RotateCcw className="w-5 h-5" />
        </button>
      )}
      <button
        type="button"
        aria-label={muted ? 'Codka fur' : 'Codka xir'}
        onClick={() => setVoiceMuted(!muted)}
        className="w-11 h-11 rounded-full bg-white shadow-lg border border-gray-200 flex items-center justify-center text-green-700 active:scale-95 transition"
      >
        {muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
      </button>
    </div>
  );
};

export default VoicePromptControls;
