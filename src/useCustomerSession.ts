import { useEffect, useState } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase, supabaseCustomer } from './supabaseClient';

const useAuthSession = (client: SupabaseClient | null, accountType: 'admin' | 'customer') => {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!client) {
      setLoading(false);
      return undefined;
    }

    let active = true;
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      setError('');
      setLoading(false);
    });

    client.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) {
        console.error(`Unable to check the ${accountType} session.`, sessionError);
        setError(`We could not verify your ${accountType} session. Please try again.`);
      } else {
        setSession(data.session);
      }
      setLoading(false);
    }).catch((sessionError: unknown) => {
      if (!active) return;
      console.error(`Unable to check the ${accountType} session.`, sessionError);
      setError(`We could not verify your ${accountType} session. Please try again.`);
      setLoading(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [accountType, client]);

  return { session, loading, error };
};

export const useCustomerSession = () => useAuthSession(supabaseCustomer, 'customer');

export const useAdminSession = () => useAuthSession(supabase, 'admin');