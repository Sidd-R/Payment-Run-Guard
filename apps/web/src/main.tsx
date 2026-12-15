import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes } from 'react-router-dom';
import './index.css';
import { Home } from './pages/Home';
import { DashboardPage } from './pages/Dashboard';
import { ReportPage } from './pages/Report';
import { RunPage } from './pages/Run';
import { SettingsPage } from './pages/Settings';
import { HealthDot } from './components/HealthDot';
import { cn } from './lib/utils';

const navClass = ({ isActive }: { isActive: boolean }): string =>
  cn('rounded-md px-2.5 py-1 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', isActive ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:text-foreground');

function Shell() {
  return (
    <div className="min-h-screen">
      <header className="border-b bg-card print:hidden">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between px-6 py-3">
          <div className="flex items-center gap-6">
            <Link to="/" className="flex items-center gap-2 rounded-md font-semibold tracking-tight focus-visible:ring-2 focus-visible:ring-ring">
              <span aria-hidden className="grid size-7 place-items-center rounded-md bg-primary text-sm text-primary-foreground">₹</span>
              Payment Run Guard
            </Link>
            <nav aria-label="Main" className="flex gap-1">
              <NavLink to="/" end className={navClass}>Runs</NavLink>
              <NavLink to="/dashboard" className={navClass}>Dashboard</NavLink>
              <NavLink to="/settings" className={navClass}>Settings</NavLink>
            </nav>
          </div>
          <HealthDot />
        </div>
      </header>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/runs/:id" element={<RunPage />} />
        <Route path="/runs/:id/report" element={<ReportPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Routes>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  </StrictMode>,
);
