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
import { OrgStructure } from './pages/OrgStructure';
import { Positions } from './pages/Positions';
import { Employees } from './pages/Employees';
import { Products } from './pages/Products';
import { Shops } from './pages/Shops';
import { Ingest } from './pages/Ingest';
import { Connector } from './pages/Connector';
import { Metrics } from './pages/Metrics';
import { Targets } from './pages/Targets';
import { Config } from './pages/Config';
import { Attribution } from './pages/Attribution';
import { Incentive } from './pages/Incentive';
import { IncentiveDetail } from './pages/IncentiveDetail';
import { Payouts } from './pages/Payouts';
import { Portfolio } from './pages/Portfolio';
import { Cockpit } from './pages/Cockpit';
import { IncentiveHealth } from './pages/IncentiveHealth';
import { ReviewPacks } from './pages/ReviewPacks';
import { AdsDaily } from './pages/AdsDaily';
import { CaliberDiff } from './pages/CaliberDiff';
import { Actions } from './pages/Actions';
import { Performance } from './pages/Performance';
import { Todos } from './pages/Todos';
import { Breakdown } from './pages/Breakdown';
import { Tickets } from './pages/Tickets';
import { Compliance } from './pages/Compliance';
import { Rules } from './pages/Rules';
import { AdStrategy } from './pages/AdStrategy';
import { LifecycleGears, LifecycleLaunch, LifecycleLaunches } from './pages/Lifecycle';
import { Forecast } from './pages/Forecast';
import { Keywords } from './pages/Keywords';
import { Marketing } from './pages/Marketing';
import { Diligence } from './pages/Diligence';
import { StrategyMap } from './pages/StrategyMap';
import { ProductGovernance } from './pages/ProductGovernance';
import { Analysis } from './pages/Analysis';
import { Settlement } from './pages/Settlement';
import { SalesRebuild } from './pages/SalesRebuild';
import { Supply } from './pages/Supply';
import { Cs } from './pages/Cs';
import { ListingChanges } from './pages/ListingChanges';
import { OrgSwitch } from './pages/OrgSwitch';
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
        <Route path="org/structure" element={<OrgStructure />} />
        <Route path="org/positions" element={<Positions />} />
        <Route path="org/employees" element={<Employees />} />
        <Route path="org/switch" element={<OrgSwitch />} />
        <Route path="analysis" element={<Analysis />} />
        <Route path="mdm/products" element={<Products />} />
        <Route path="mdm/shops" element={<Shops />} />
        <Route path="products/governance" element={<ProductGovernance />} />
        <Route path="platform/ingest" element={<Ingest />} />
        <Route path="platform/connector" element={<Connector />} />
        <Route path="platform/metrics" element={<Metrics />} />
        <Route path="planning/targets" element={<Targets />} />
        <Route path="planning/breakdown" element={<Breakdown />} />
        <Route path="todos" element={<Todos />} />
        <Route path="tickets" element={<Tickets />} />
        <Route path="compliance/certs" element={<Compliance />} />
        <Route path="rules" element={<Rules />} />
        <Route path="platform/config" element={<Config />} />
        <Route path="incentive/attribution" element={<Attribution />} />
        <Route path="strategy/portfolio" element={<Portfolio />} />
        <Route path="strategy/map" element={<StrategyMap />} />
        <Route path="review/cockpit" element={<Cockpit />} />
        <Route path="review/incentive-health" element={<IncentiveHealth />} />
        <Route path="review/packs" element={<ReviewPacks />} />
        <Route path="review/actions" element={<Actions />} />
        <Route path="review/caliber-diff" element={<CaliberDiff />} />
        <Route path="ads/daily" element={<AdsDaily />} />
        <Route path="ads/strategy" element={<AdStrategy />} />
        <Route path="lifecycle/gears" element={<LifecycleGears />} />
        <Route path="forecast" element={<Forecast />} />
        <Route path="keywords" element={<Keywords />} />
        <Route path="marketing" element={<Marketing />} />
        <Route path="product/diligence" element={<Diligence />} />
        <Route path="lifecycle/launches" element={<LifecycleLaunches />} />
        <Route path="lifecycle/launches/:id" element={<LifecycleLaunch />} />
        <Route path="incentive/runs" element={<Incentive />} />
        <Route path="incentive/detail" element={<IncentiveDetail />} />
        <Route path="incentive/payouts" element={<Payouts />} />
        <Route path="performance/appraisal" element={<Performance />} />
        <Route path="finance/profit" element={<Metrics key="profit" initialTab="parents" />} />
        <Route path="finance/settlement" element={<Settlement />} />
        <Route path="finance/sales-rebuild" element={<SalesRebuild />} />
        <Route path="supply" element={<Supply />} />
        <Route path="cs" element={<Cs />} />
        <Route path="listing/changes" element={<ListingChanges />} />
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
