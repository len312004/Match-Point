import { useEffect, useState } from 'react';
import { useCustomerSession } from './useCustomerSession';
import { supabaseCustomer as supabase } from './supabaseClient';

const CUSTOMER_AVATAR_BUCKET = 'customer-avatars';

const getCustomerName = (metadata: Record<string, unknown> | undefined) =>
  typeof metadata?.full_name === 'string' && metadata.full_name.trim()
    ? metadata.full_name.trim()
    : '';

function CustomerProfileLink({ className = 'customer-profile' }: { className?: string }) {
  const { session } = useCustomerSession();
  const name = getCustomerName(session?.user.user_metadata);
  const avatarPath = typeof session?.user.user_metadata.avatar_path === 'string'
    ? session.user.user_metadata.avatar_path
    : '';
  const [avatarUrl, setAvatarUrl] = useState('');

  useEffect(() => {
    if (!supabase || !avatarPath) {
      setAvatarUrl('');
      return undefined;
    }

    let active = true;
    supabase.storage.from(CUSTOMER_AVATAR_BUCKET).createSignedUrl(avatarPath, 60 * 60)
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          console.error('Unable to load the customer profile photo.', error);
          setAvatarUrl('');
          return;
        }
        setAvatarUrl(data.signedUrl);
      })
      .catch((error: unknown) => {
        if (!active) return;
        console.error('Unable to load the customer profile photo.', error);
        setAvatarUrl('');
      });

    return () => { active = false; };
  }, [avatarPath]);

  return (
    <a className={className} href="/account">
      <span>{avatarUrl ? <img src={avatarUrl} alt="" /> : name ? name[0].toUpperCase() : 'G'}</span>
      <strong>{name || 'Guest'}<small>{session ? 'Your profile' : 'Sign in'}</small></strong>
    </a>
  );
}

export default CustomerProfileLink;
