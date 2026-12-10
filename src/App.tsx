import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PaySplitAuthProvider, usePaySplitAuth } from './lib/authContext.tsx';
import { ThemeProvider } from './lib/themeContext.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import {
  ForgotPasswordPage,
  LoginPage,
  OnboardingPage,
  RegisterPage,
  ResetPasswordPage,
} from './pages/AuthPages.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { KycPage } from './pages/KycPage.tsx';
import { SalarySettingsPage } from './pages/SalarySettingsPage.tsx';
import { BeneficiaryDetailPage, BeneficiariesPage } from './pages/BeneficiariesPage.tsx';
import { RuleDetailPage, RulesPage } from './pages/RulesPage.tsx';
import { SavingsPage, WalletDetailPage } from './pages/SavingsPage.tsx';
import { CycleDetailPage, CyclesPage } from './pages/CyclesPage.tsx';
import {
  ReceiptPage,
  StatementsPage,
  TransactionDetailPage,
  TransactionsPage,
} from './pages/TransactionsPage.tsx';
import {
  NotificationsPage,
  ProfileSettingsPage,
} from './pages/NotificationsAndProfilePages.tsx';
import { AdminPage } from './pages/AdminPage.tsx';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 10_000,
    },
  },
});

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
            <Routes>
            <Route path="/" element={<LandingPage />} />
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
          </BrowserRouter>
        </PaySplitAuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
