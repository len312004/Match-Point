import { FormEvent, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import './AdminAuthPage.css';

type AdminAuthMode = 'login' | 'forgot';

type AdminAuthPageProps = {
  sessionError?: string;
};

function AdminAuthPage({ sessionError = '' }: AdminAuthPageProps) {
  const [mode, setMode] = useState<AdminAuthMode>('login');
  const [adminName, setAdminName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const changeMode = (nextMode: AdminAuthMode) => {
    setMode(nextMode);
    setError('');
    setMessage('');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setMessage('');
    if (!supabase) {
      setError('Administrator authentication is not configured.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'forgot') {
        const { error: resetError } = await supabase.functions.invoke('admin-username-auth', {
          body: { action: 'recover', adminName: adminName.trim() },
        });
        if (resetError) {
          console.error('Administrator password recovery request failed.', resetError);
          setError('Password recovery is unavailable. Please contact the system administrator.');
        } else {
          setMessage('If the admin name is configured, password reset instructions will be sent to the administrator email.');
        }
        return;
      }

      const { data, error: signInError } = await supabase.functions.invoke<{
        access_token: string;
        refresh_token: string;
      }>('admin-username-auth', {
        body: { action: 'login', adminName: adminName.trim(), password },
      });
     if (signInError) {
  console.error('Administrator username sign-in failed.', signInError);
  const response = signInError.context instanceof Response ? signInError.context : undefined;
  const status = response?.status;
  let detail = '';
  try { detail = response ? (await response.clone().json())?.error ?? '' : ''; } catch { /* body not JSON */ }
  setError(status === 401
    ? 'The admin name, email, or password is incorrect.'
    : status === 404
      ? 'The admin-username-auth function is not deployed to Supabase.'
      : status
        ? `Admin sign-in failed (HTTP ${status})${detail ? `: ${detail}` : ''}.`
        : 'Could not reach the admin sign-in function (network or CORS error).');
  return;
}
      if (!data?.access_token || !data.refresh_token) {
        throw new Error('The administrator login endpoint returned an incomplete session.');
      }

      const { error: sessionError } = await supabase.auth.setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
      });
      if (sessionError) throw sessionError;

      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      if (!userData.user) throw new Error('The administrator session could not be verified.');
      window.location.assign('/');
    } catch (authError) {
      console.error('Administrator authentication request failed.', authError);
      setError('We could not complete your request. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="admin-auth-page">
      <section className="admin-auth-card">
        <a className="admin-auth-brand" href="/explore">
          <img src="/match-point-logo.jpg" alt="" />
          <span>Match Point</span>
        </a>
        <div className="admin-auth-heading">
          <span><ShieldCheck size={17} /> ADMINISTRATOR ACCESS</span>
          <h1>{mode === 'login' ? 'Log in' : 'Reset your password'}</h1>
          <p>{mode === 'login'
            ? 'Enter the configured admin name or account email and password to manage this venue.'
            : 'Enter your admin name or account email to request a secure reset link.'}</p>
        </div>
        <p className="admin-auth-note">Only the admin account configured in Supabase can access this dashboard.</p>
        {!isSupabaseConfigured && <p className="admin-auth-error" role="alert">Set up Supabase authentication before signing in.</p>}
        {sessionError && <p className="admin-auth-error" role="alert">{sessionError}</p>}
        {message && <p className="admin-auth-message" role="status">{message}</p>}
        <form onSubmit={(event) => { void submit(event); }}>
          <label>Admin name or email<input required type="text" autoComplete="username" value={adminName} onChange={(event) => setAdminName(event.target.value)} placeholder="Admin name or email" /></label>
          {mode === 'login' && <label>Password<input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Your password" /></label>}
          {error && <p className="admin-auth-error" role="alert">{error}</p>}
          <button className="admin-auth-submit" type="submit" disabled={submitting || !isSupabaseConfigured}>
            {submitting ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Send reset link'}
          </button>
        </form>
        {mode === 'login'
          ? <button className="admin-auth-secondary" type="button" onClick={() => changeMode('forgot')}>Forgot password?</button>
          : <button className="admin-auth-secondary" type="button" onClick={() => changeMode('login')}>Back to admin sign in</button>}
        <a className="admin-auth-customer-link" href="/explore">Return to customer site</a>
      </section>
    </main>
  );
}

export default AdminAuthPage;
