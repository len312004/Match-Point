import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import AdminAuthPage from './AdminAuthPage.tsx';
import AdminRoute from './AdminRoute.tsx';
import CustomerExplorePage from './CustomerExplorePage.tsx';
import CustomerLoyaltyPage from './CustomerLoyaltyPage.tsx';
import CustomerOpenPlayPage from './CustomerOpenPlayPage.tsx';
import CustomerPaymentReturnPage from './CustomerPaymentReturnPage.tsx';
import CustomerAuthPage, { CustomerAccountRoute, CustomerBookingRoute, CustomerMyBookingsRoute, CustomerPasswordResetPage } from './CustomerAuthPage.tsx';
import { migrateDefaultCourtName } from './courtNames.ts';
import './index.css';
import './open-plays.css';

migrateDefaultCourtName();

const isCustomerBookingPage = window.location.pathname.startsWith('/court/');
const isCustomerAccountPage = window.location.pathname === '/account' || window.location.pathname === '/account/';
const isCustomerMyBookingsPage = window.location.pathname === '/my-bookings' || window.location.pathname === '/my-bookings/';
const isCustomerLoginPage = window.location.pathname === '/customer-login' || window.location.pathname === '/customer-login/';
const isCustomerPasswordResetPage = window.location.pathname === '/reset-password' || window.location.pathname === '/reset-password/';
const isCustomerPaymentReturnPage = window.location.pathname === '/payment-return' || window.location.pathname === '/payment-return/';
const isAdminLoginPage = window.location.pathname === '/admin-login' || window.location.pathname === '/admin-login/';
const isCustomerOpenPlayPage = window.location.pathname === '/open-plays' || window.location.pathname.startsWith('/open-plays/');
const isCustomerLoyaltyPage = window.location.pathname === '/loyalty' || window.location.pathname === '/loyalty/';
const isCustomerExplorePage = window.location.pathname === '/explore' || window.location.pathname === '/explore/';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isCustomerBookingPage
      ? <CustomerBookingRoute />
      : isCustomerAccountPage
        ? <CustomerAccountRoute />
        : isCustomerMyBookingsPage
          ? <CustomerMyBookingsRoute />
        : isCustomerLoginPage
          ? <CustomerAuthPage initialMode="login" />
        : isCustomerPasswordResetPage
          ? <CustomerPasswordResetPage />
        : isCustomerPaymentReturnPage
          ? <CustomerPaymentReturnPage />
        : isAdminLoginPage
          ? <AdminAuthPage />
      : isCustomerOpenPlayPage
        ? <CustomerOpenPlayPage />
        : isCustomerLoyaltyPage
          ? <CustomerLoyaltyPage />
          : isCustomerExplorePage
            ? <CustomerExplorePage />
            : <AdminRoute />}
  </StrictMode>
);
