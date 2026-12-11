import { ReactNode, useEffect, useState } from 'react';
import { Session } from '@supabase/supabase-js';
import Login from '../pages/Login';
import { supabase, supabaseEnabled } from '../lib/supabase';

export default function AuthGate({ children }: { children: ReactNode }) {
  const localDemoMode = import.meta.env.VITE_LOCAL_DEMO_MODE === 'true';
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [authMessage, setAuthMessage] = useState('');

  if (localDemoMode) return <>{children}</>;

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setLoading(false);
      return;
    }

    let mounted = true;
    let revision = 0;
    let approvedUserId: string | null = null;

    // Supabase awaits auth listeners while it holds its session lock. A listener
    // that awaits another Supabase request can deadlock login and every save that
    // needs a token. Defer the profile request until the listener has returned.
    const { data: listener } = client.auth.onAuthStateChange((_event, nextSession) => {
      const currentRevision = ++revision;
      if (!nextSession) {
        approvedUserId = null;
        window.localStorage.removeItem('vejoy_user_role');
        window.localStorage.removeItem('vejoy_user_username');
        setSession(null);
        setLoading(false);
        return;
      }

      if (approvedUserId === nextSession.user.id) {
        setSession(nextSession);
        setLoading(false);
        return;
      }

      setLoading(true);
      window.setTimeout(() => {
        void (async () => {
          try {
            const { data: profile, error } = await client.from('profiles')
              .select('status, role, username')
              .eq('id', nextSession.user.id)
              .maybeSingle<{ status: string; role: string; username: string }>();
            if (!mounted || currentRevision !== revision) return;
            if (error) {
              setAuthMessage('Could not verify your account. Reload to retry.');
              setSession(null);
            } else if (profile?.status === 'approved') {
              approvedUserId = nextSession.user.id;
              window.localStorage.setItem('vejoy_user_role', profile.role);
              window.localStorage.setItem('vejoy_user_username', profile.username || nextSession.user.user_metadata?.username || '');
              setAuthMessage('');
              setSession(nextSession);
            } else {
              setAuthMessage('Your account is awaiting owner approval.');
              setSession(null);
              void client.auth.signOut();
            }
          } catch {
            if (!mounted || currentRevision !== revision) return;
            setAuthMessage('Could not verify your account. Reload to retry.');
            setSession(null);
          } finally {
            if (mounted && currentRevision === revision) setLoading(false);
          }
        })();
      }, 0);
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  if (loading) {
    return <div className="min-h-screen bg-slate-950 flex items-center justify-center text-sm text-slate-400">Checking secure session...</div>;
  }

  if (!supabaseEnabled || !session) return <Login message={authMessage} />;
  return <>{children}</>;
}
