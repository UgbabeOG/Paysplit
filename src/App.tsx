import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PaySplitAuthProvider, usePaySplitAuth } from './lib/authContext.tsx';
import { ThemeProvider } from './lib/themeContext.tsx';

const LandingPage = lazy(() =>
  import('./pages/LandingPage.tsx').then((module) => ({ default: module.LandingPage })),
);
const LoginPage = lazy(() =>
  import('./pages/AuthPages.tsx').then((module) => ({ default: module.LoginPage })),
);
const RegisterPage = lazy(() =>
  import('./pages/AuthPages.tsx').then((module) => ({ default: module.RegisterPage })),
);
const ForgotPasswordPage = lazy(() =>
  import('./pages/AuthPages.tsx').then((module) => ({ default: module.ForgotPasswordPage })),
);
const ResetPasswordPage = lazy(() =>
  import('./pages/AuthPages.tsx').then((module) => ({ default: module.ResetPasswordPage })),
);
const OnboardingPage = lazy(() =>
  import('./pages/AuthPages.tsx').then((module) => ({ default: module.OnboardingPage })),
);
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage.tsx').then((module) => ({ default: module.DashboardPage })),
);
const KycPage = lazy(() =>
  import('./pages/KycPage.tsx').then((module) => ({ default: module.KycPage })),
);
const SalarySettingsPage = lazy(() =>
  import('./pages/SalarySettingsPage.tsx').then((module) => ({ default: module.SalarySettingsPage })),
);
const BeneficiariesPage = lazy(() =>
  import('./pages/BeneficiariesPage.tsx').then((module) => ({ default: module.BeneficiariesPage })),
);
const BeneficiaryDetailPage = lazy(() =>
  import('./pages/BeneficiariesPage.tsx').then((module) => ({ default: module.BeneficiaryDetailPage })),
);
const RulesPage = lazy(() =>
  import('./pages/RulesPage.tsx').then((module) => ({ default: module.RulesPage })),
);
const RuleDetailPage = lazy(() =>
  import('./pages/RulesPage.tsx').then((module) => ({ default: module.RuleDetailPage })),
);
const SavingsPage = lazy(() =>
  import('./pages/SavingsPage.tsx').then((module) => ({ default: module.SavingsPage })),
);
const WalletDetailPage = lazy(() =>
  import('./pages/SavingsPage.tsx').then((module) => ({ default: module.WalletDetailPage })),
);
const CycleDetailPage = lazy(() =>
  import('./pages/CyclesPage.tsx').then((module) => ({ default: module.CycleDetailPage })),
);
const CyclesPage = lazy(() =>
  import('./pages/CyclesPage.tsx').then((module) => ({ default: module.CyclesPage })),
);
const TransactionsPage = lazy(() =>
  import('./pages/TransactionsPage.tsx').then((module) => ({ default: module.TransactionsPage })),
);
const TransactionDetailPage = lazy(() =>
  import('./pages/TransactionsPage.tsx').then((module) => ({ default: module.TransactionDetailPage })),
);
const ReceiptPage = lazy(() =>
  import('./pages/TransactionsPage.tsx').then((module) => ({ default: module.ReceiptPage })),
);
const StatementsPage = lazy(() =>
  import('./pages/TransactionsPage.tsx').then((module) => ({ default: module.StatementsPage })),
);
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsAndProfilePages.tsx').then((module) => ({ default: module.NotificationsPage })),
);
const ProfileSettingsPage = lazy(() =>
  import('./pages/NotificationsAndProfilePages.tsx').then((module) => ({ default: module.ProfileSettingsPage })),
);
const AdminPage = lazy(() =>
  import('./pages/AdminPage.tsx').then((module) => ({ default: module.AdminPage })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 10_000,
    },
  },
});

function LandingRoute() {
  const { isLoading, isAuthenticated } = usePaySplitAuth();
  const location = useLocation();
  // Arriving via the PaySplit logo (?from=logo) intentionally shows the
  // landing page even when signed in; every other visit to "/" sends a
  // signed-in user straight to their dashboard.
  const fromLogo = new URLSearchParams(location.search).get('from') === 'logo';
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-app text-sm text-ink-3">
        Verifying session...
      </div>
    );
  }
  if (isAuthenticated && !fromLogo) {
    return <Navigate to="/dashboard" replace />;
  }
  return <LandingPage />;
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isLoading, isAuthenticated } = usePaySplitAuth();
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-app text-sm text-ink-3">
        Verifying session...
      </div>
    );
  }
  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <PaySplitAuthProvider>
          <BrowserRouter>
            <Suspense
              fallback={
                <div className="min-h-screen flex items-center justify-center bg-app text-sm text-ink-3">
                  Loading PaySplit...
                </div>
              }
            >
            <Routes>
            <Route path="/" element={<LandingRoute />} />
            <Route path="/login/*" element={<LoginPage />} />
            <Route path="/register/*" element={<RegisterPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/admin/*" element={<AdminPage />} />

            <Route
              path="/onboarding"
              element={
                <ProtectedRoute>
                  <OnboardingPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute>
                  <DashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/kyc"
              element={
                <ProtectedRoute>
                  <KycPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/settings/salary"
              element={
                <ProtectedRoute>
                  <SalarySettingsPage />
                </ProtectedRoute>
              }
            />
            <Route path="/destinations" element={<Navigate to="/savings" replace />} />
            <Route
              path="/beneficiaries"
              element={
                <ProtectedRoute>
                  <BeneficiariesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/beneficiaries/:id"
              element={
                <ProtectedRoute>
                  <BeneficiaryDetailPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/rules"
              element={
                <ProtectedRoute>
                  <RulesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/rules/preview"
              element={
                <ProtectedRoute>
                  <RulesPage focusPreview />
                </ProtectedRoute>
              }
            />
            <Route
              path="/rules/:id"
              element={
                <ProtectedRoute>
                  <RuleDetailPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/savings"
              element={
                <ProtectedRoute>
                  <SavingsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/savings/:id"
              element={
                <ProtectedRoute>
                  <WalletDetailPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/cycles"
              element={
                <ProtectedRoute>
                  <CyclesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/cycles/:id"
              element={
                <ProtectedRoute>
                  <CycleDetailPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/transactions"
              element={
                <ProtectedRoute>
                  <TransactionsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/transactions/:id"
              element={
                <ProtectedRoute>
                  <TransactionDetailPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/transactions/:id/receipt"
              element={
                <ProtectedRoute>
                  <ReceiptPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/statements"
              element={
                <ProtectedRoute>
                  <StatementsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/notifications"
              element={
                <ProtectedRoute>
                  <NotificationsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/settings/profile"
              element={
                <ProtectedRoute>
                  <ProfileSettingsPage />
                </ProtectedRoute>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </Suspense>
          </BrowserRouter>
        </PaySplitAuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
