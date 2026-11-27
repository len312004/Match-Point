import { useEffect, useState } from 'react';
import App from './App';
import AdminAuthPage from './AdminAuthPage';
import { supabase } from './supabaseClient';
import { useAdminSession } from './useCustomerSession';

function AdminRoute() {
  const { session, loading, error } = useAdminSession();
  const sessionKey = session?.access_token || '';
  const [verifiedSessionKey, setVerifiedSessionKey] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [verificationError, setVerificationError] = useState('');

  useEffect(() => {
    let active = true;
    setIsAdmin(false);
    setVerificationError('');
    if (!sessionKey || !supabase) {
      setVerifiedSessionKey(sessionKey);
      return () => { active = false; };
    }

    setVerifiedSessionKey('');
    supabase.functions.invoke<{ authorized: boolean }>('admin-username-auth', {
      body: { action: 'verify' },
    }).then(({ data, error: verifyError }) => {
      if (!active) return;
      if (verifyError) {
        console.error('Unable to verify the administrator account.', verifyError);
        const status = verifyError.context instanceof Response ? verifyError.context.status : undefined;
        setVerificationError(status === 400 || status === 404
          ? 'The admin sign-in service needs an update. Deploy the latest admin-username-auth function, then sign in again.'
          : 'We could not verify your admin account. Check the Supabase function configuration and try again.');
      } else {
        setIsAdmin(data?.authorized === true);
      }
      setVerifiedSessionKey(sessionKey);
    }).catch((verifyError: unknown) => {
      if (!active) return;
      console.error('Unable to verify the administrator account.', verifyError);
      setVerificationError('We could not verify your admin account. Please sign in again.');
      setVerifiedSessionKey(sessionKey);
    });

    return () => { active = false; };
  }, [sessionKey]);

  if (loading || (sessionKey && verifiedSessionKey !== sessionKey)) {
    return <div className="customer-auth-loading" role="status">Verifying administrator access…</div>;
  }

  if (sessionKey && isAdmin) return <App />;

  const sessionError = verificationError || (session
    ? 'This account is not authorized to access the admin dashboard.'
    : error);

  return <AdminAuthPage sessionError={sessionError} />;
}

export default AdminRoute;
