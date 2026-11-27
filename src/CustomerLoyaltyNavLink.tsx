import { useCustomerSession } from './useCustomerSession';

function CustomerLoyaltyNavLink({ active = false }: { active?: boolean }) {
  const { session, loading } = useCustomerSession();

  return (
    <a
      className={active ? 'active' : undefined}
      href={session ? '/loyalty' : '/customer-login'}
      aria-current={active ? 'page' : undefined}
      aria-disabled={loading}
      onClick={(event) => { if (loading) event.preventDefault(); }}
    >
      Loyalty
    </a>
  );
}

export default CustomerLoyaltyNavLink;
