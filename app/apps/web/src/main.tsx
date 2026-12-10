import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { SessionProvider, useSession } from './lib/session';
import { Audit } from './pages/Audit';
import { Home } from './pages/Home';
import { Identity } from './pages/Identity';
import { Login } from './pages/Login';
import { PlannedApp } from './pages/PlannedApp';
import { Registry } from './pages/Registry';
import { ToolFrame } from './pages/ToolFrame';
import './styles.css';

function App() {
  const { user, loading } = useSession();
  if (loading) return <div className="loading">加载中…</div>;
  if (!user) return <Login />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="tools/:code" element={<ToolFrame />} />
        <Route path="apps/:code" element={<PlannedApp />} />
        <Route path="platform/registry" element={<Registry />} />
        <Route path="platform/identity" element={<Identity />} />
        <Route path="platform/audit" element={<Audit />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
