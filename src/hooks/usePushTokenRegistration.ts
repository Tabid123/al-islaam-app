import { useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';

/**
 * The Capacitor app exposes its FCM token to the web layer as
 * localStorage `al_islaam_fcm_token` / window.__AL_ISLAAM_FCM_TOKEN__.
 * Register it server-side so the admin "Notification Dir" page can push
 * to this device. Silent no-op in a normal browser (no token).
 */
export function usePushTokenRegistration() {
  useEffect(() => {
    let cancelled = false;

    const readToken = (): string => {
      try {
        const w = window as unknown as { __AL_ISLAAM_FCM_TOKEN__?: string };
        return w.__AL_ISLAAM_FCM_TOKEN__ || localStorage.getItem('al_islaam_fcm_token') || '';
      } catch {
        return '';
      }
    };

    const register = async () => {
      const token = readToken().trim();
      if (!token || cancelled) return;
      const { data: { session } } = await supabase.auth.getSession();
      const marker = `${token}:${session?.user?.id || 'anon'}`;
      try {
        if (sessionStorage.getItem('al_islaam_push_registered') === marker) return;
      } catch { /* ignore */ }
      const { error } = await supabase.functions.invoke('register-push-token', {
        body: { token, platform: 'android' },
      });
      if (!error && !cancelled) {
        try { sessionStorage.setItem('al_islaam_push_registered', marker); } catch { /* ignore */ }
      }
    };

    // Native layer may set the token shortly after first paint.
    const timers = [0, 1500, 4000, 10000].map((ms) => setTimeout(register, ms));
    const { data: sub } = supabase.auth.onAuthStateChange(() => { register(); });
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
      sub.subscription.unsubscribe();
    };
  }, []);
}
