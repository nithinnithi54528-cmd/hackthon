import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { ToastProvider } from './components/ui/Toast';
import { Layout } from './components/Layout';
import { LoadingSpinner } from './components/ui';

import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { GisMapPage } from './pages/GisMapPage';
import { CheckPostsPage } from './pages/CheckPostsPage';
import { VehicleInspectionPage } from './pages/VehicleInspectionPage';
import { DriverPassengerPage } from './pages/DriverPassengerPage';
import { DocumentVerificationPage } from './pages/DocumentVerificationPage';
import { CashGoodsPage } from './pages/CashGoodsPage';
import { ViolationManagementPage } from './pages/ViolationManagementPage';
import { IncidentManagementPage } from './pages/IncidentManagementPage';
import { EvidenceManagementPage } from './pages/EvidenceManagementPage';
import { LiveMonitoringPage } from './pages/LiveMonitoringPage';
import { AlertsPage } from './pages/AlertsPage';
import { ReportsAnalyticsPage } from './pages/ReportsAnalyticsPage';
import { SynchronizationPage } from './pages/SynchronizationPage';
import { AdministrationPage } from './pages/AdministrationPage';
import { VerifyPassPage } from './pages/VerifyPassPage';

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <LoadingSpinner label="Verifying authorized session..." />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
};

export const App: React.FC = () => {
  return (
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/verify-pass/:code" element={<VerifyPassPage />} />
            <Route
              path="/"
              element={
                <ProtectedRoute>
                  <Layout />
                </ProtectedRoute>
              }
            >
              <Route index element={<Navigate to="/dashboard" replace />} />
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="gis-map" element={<GisMapPage />} />
              <Route path="check-posts" element={<CheckPostsPage />} />
              <Route path="inspections" element={<VehicleInspectionPage />} />
              <Route path="persons" element={<DriverPassengerPage />} />
              <Route path="documents" element={<DocumentVerificationPage />} />
              <Route path="cash-goods" element={<CashGoodsPage />} />
              <Route path="violations" element={<ViolationManagementPage />} />
              <Route path="incidents" element={<IncidentManagementPage />} />
              <Route path="evidence" element={<EvidenceManagementPage />} />
              <Route path="live-monitoring" element={<LiveMonitoringPage />} />
              <Route path="alerts" element={<AlertsPage />} />
              <Route path="reports" element={<ReportsAnalyticsPage />} />
              <Route path="sync" element={<SynchronizationPage />} />
              <Route path="admin" element={<AdministrationPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
  );
};

export default App;
