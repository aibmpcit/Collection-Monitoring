import { AnimatePresence, motion } from "framer-motion";
import {
  BarChart3,
  Building2,
  CalendarCheck,
  Landmark,
  FileText,
  History,
  LogOut,
  Menu,
  ScrollText,
  Settings,
  Users,
  UsersRound,
  WalletCards,
  X
} from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { SystemLogo } from "./components/SystemLogo";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { useAuth } from "./context/AuthContext";
import { useActivityTracking } from "./services/activity";
import { displayName } from "./services/format";
import { homePath } from "./services/permissions";
import { ActivityLogPage } from "./pages/ActivityLogPage";
import { AnalyticsPage } from "./pages/AnalyticsPage";
import { BranchesPage } from "./pages/BranchesPage";
import { BorrowersPage } from "./pages/BorrowersPage";
import { DashboardPage } from "./pages/DashboardPage";
import { LoanDetailsPage } from "./pages/LoanDetailsPage";
import { LoansPage } from "./pages/LoansPage";
import { LoginPage } from "./pages/LoginPage";
import { OverdueReportPage } from "./pages/OverdueReportPage";
import { ReportsPage } from "./pages/ReportsPage";
import { StaffPage } from "./pages/StaffPage";
import { SettledAccountsPage } from "./pages/SettledAccountsPage";
import { CollectorHistoryPage } from "./pages/CollectorHistoryPage";
import { BranchPage } from "./pages/BranchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { loadRemarkCategories, useRemarkCategories } from "./constants/remarkCategories";
import { TodayPage } from "./pages/TodayPage";

interface NavDefinition {
  to: string;
  label: string;
  icon: JSX.Element;
  visible: (role?: string) => boolean;
  /** Admin menu section; field roles' short menu has no sections. */
  group?: NavGroup;
}

type NavGroup = "overview" | "collections" | "admin";
const GROUP_LABELS: Record<NavGroup, string> = { overview: "Overview", collections: "Collections", admin: "Admin" };

// Collectors and LAS work from Today; admins keep the Dashboard and the full records.
const isFieldRole = (role?: string) => role === "staff" || role === "las";

const NAV_ITEMS: NavDefinition[] = [
  {
    to: "/today",
    label: "Today",
    icon: <CalendarCheck size={18} />,
    visible: isFieldRole
  },
  {
    to: "/dashboard",
    label: "Dashboard",
    icon: <BarChart3 size={18} />,
    visible: (role) => !isFieldRole(role),
    group: "overview"
  },
  {
    to: "/reports",
    label: "Reports",
    icon: <FileText size={18} />,
    visible: (role) => role === "super_admin" || role === "branch_admin",
    group: "overview"
  },
  {
    // LAS see what the branch recorded (payments, actions taken, settled accounts) on one page.
    to: "/branch",
    label: "Branch",
    icon: <Landmark size={18} />,
    visible: (role) => role === "las"
  },
  {
    to: "/loans",
    label: "Collections",
    icon: <WalletCards size={18} />,
    visible: (role) => !isFieldRole(role),
    group: "collections"
  },
  {
    to: "/borrowers",
    label: "Members",
    icon: <Users size={18} />,
    visible: (role) => !isFieldRole(role),
    group: "collections"
  },
  {
    to: "/collector-history",
    label: "History",
    icon: <History size={18} />,
    visible: () => true,
    group: "collections"
  },
  {
    to: "/staff",
    label: "Accounts",
    icon: <UsersRound size={18} />,
    visible: (role) => role === "super_admin" || role === "branch_admin",
    group: "admin"
  },
  {
    to: "/branches",
    label: "Branches",
    icon: <Building2 size={18} />,
    visible: (role) => role === "super_admin",
    group: "admin"
  },
  {
    // The choice lists every branch uses (Action Taken categories), so super admins only.
    to: "/settings",
    label: "Settings",
    icon: <Settings size={18} />,
    visible: (role) => role === "super_admin",
    group: "admin"
  },
  {
    // Who did what, and when, across every branch.
    to: "/activity-log",
    label: "Activity log",
    icon: <ScrollText size={18} />,
    visible: (role) => role === "super_admin",
    group: "admin"
  }
];

function NavItem({ to, label, icon, onClick }: { to: string; label: string; icon: JSX.Element; onClick?: () => void }) {
  return (
    <NavLink
      to={to}
      onClick={onClick}
      title={label}
      aria-label={label}
      className={({ isActive }) =>
        `sidebar-nav-link group inline-flex min-w-max items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold transition lg:min-w-0 ${
          isActive
            ? "bg-white text-brand-700"
            : "text-white/80 hover:bg-white/15 hover:text-white"
        }`
      }
    >
      <span className="sidebar-icon inline-flex h-7 w-7 items-center justify-center rounded-lg text-inherit">
        {icon}
      </span>
      <span className="sidebar-text">{label}</span>
    </NavLink>
  );
}

/** SUPER_ADMIN -> "Super admin" */
function roleLabel(role?: string) {
  if (!role) return "";
  const words = role.toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function WorkspaceSidebar({
  username,
  role,
  navItems,
  onLogout,
  onNavigate
}: {
  username?: string;
  role?: string;
  navItems: NavDefinition[];
  onLogout: () => void;
  onNavigate?: () => void;
}) {
  return (
    <div className="sidebar-shell flex h-full min-h-[320px] flex-col p-4 lg:p-5">
      <Link
        to="/dashboard"
        className="sidebar-brand-link block px-3 py-3"
        aria-label="Collection Monitoring dashboard"
        onClick={onNavigate}
      >
        <div className="flex items-center gap-2">
        <SystemLogo className="h-9 w-9" />
        <div className="sidebar-brand-text min-w-0">
        <p className="sidebar-text text-xs font-semibold uppercase tracking-[0.18em] text-white/70">Operations</p>
        <p className="sidebar-text mt-1 whitespace-nowrap text-base font-bold tracking-tight text-white">Collection Monitoring</p>
        </div>
        </div>
      </Link>

      <nav className="mt-4 flex gap-2 overflow-x-auto pb-1 lg:grid lg:gap-2 lg:overflow-visible lg:pb-0">
        {navItems.map((item, index) => {
          // Admins: a section name above each group (a thin line on the closed rail). Field roles have no sections.
          const startsGroup = !isFieldRole(role) && item.group && item.group !== navItems[index - 1]?.group;
          return <Fragment key={item.to}>
            {startsGroup && <div className={`sidebar-group${index === 0 ? " sidebar-group-first" : ""}`}>
              <span className="sidebar-text">{GROUP_LABELS[item.group!]}</span>
            </div>}
            <NavItem to={item.to} label={item.label} icon={item.icon} onClick={onNavigate} />
          </Fragment>;
        })}
      </nav>

      {/* Account: initial, name and role, and a small Sign Out button on one row. Collapsed, only the initial shows. */}
      <div className="sidebar-user-card mt-4 lg:mt-auto">
        <div className="sidebar-account flex items-center gap-2 border-t border-white/15 pt-3">
          <span aria-hidden="true"
            className="inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-white/15 text-sm font-bold uppercase text-white">
            {(username ?? "?").slice(0, 1)}
          </span>
          <div className="sidebar-text min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-white">{username}</p>
            <p className="truncate text-xs text-white/70">{roleLabel(role)}</p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            aria-label="Sign Out"
            title="Sign Out"
            className="sidebar-signout-btn sidebar-text inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/80 transition hover:bg-white/15 hover:text-white"
          >
            <LogOut size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

function MobileBottomNav({ navItems, pathname }: { navItems: NavDefinition[]; pathname: string }) {
  if (typeof document === "undefined") return null;

  return createPortal(
    <nav
      style={{ gridTemplateColumns: `repeat(${Math.max(1, navItems.length)}, minmax(0, 1fr))` }}
      className="collector-mobile-bottom-nav fixed inset-x-0 bottom-0 z-[100] grid items-stretch border-t border-slate-200 bg-white px-3 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] pt-1.5 lg:hidden"
      aria-label="Mobile navigation"
    >
      {navItems.map((item) => {
        // A loan opened from the list keeps its tab lit: Today for collectors, Collections for everyone else.
        const listTab = navItems.some(nav => nav.to === "/today") && !navItems.some(nav => nav.to === "/loans") ? "/today" : "/loans";
        const isActive = pathname === item.to || (item.to === listTab && pathname.startsWith("/loan-details/"));

        // Quiet style: no block of colour, only the open tab's icon and label turn blue and bold.
        return (
          <NavLink
            key={item.to}
            to={item.to}
            aria-current={isActive ? "page" : undefined}
            className={`flex h-full min-w-0 flex-col items-center justify-center gap-1 px-1 text-xs transition ${
              isActive ? "font-extrabold text-brand-600" : "font-semibold text-slate-500 hover:text-slate-700"
            }`}
          >
            <span className="inline-flex h-6 w-6 items-center justify-center">
              {item.icon}
            </span>
            <span className="max-w-full truncate">{item.to === "/collector-history" ? "History" : item.label}</span>
          </NavLink>
        );
      })}
    </nav>,
    document.body
  );
}

function SimpleMobileSidebar({
  username,
  role,
  navItems,
  onLogout,
  onNavigate
}: {
  username?: string;
  role?: string;
  navItems: NavDefinition[];
  onLogout: () => void;
  onNavigate: () => void;
}) {
  return (
    <div className="flex h-full flex-col rounded-[24px] border border-white/80 bg-white/95 p-4 text-slate-900 shadow-[0_20px_50px_rgba(8,24,36,0.22)] backdrop-blur-xl">
      <div className="border-b border-slate-200 pb-3">
        <p className="truncate text-sm font-semibold text-slate-900">{username ?? "Admin"}</p>
        <p className="text-xs uppercase tracking-wide text-slate-500">{role?.replace("_", " ") ?? "admin"}</p>
      </div>

      <nav className="mt-3 grid gap-2">
        {navItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            className={({ isActive }) =>
              `group flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold transition ${
                isActive ? "bg-brand-600 text-white shadow-[0_10px_24px_rgba(0,61,150,0.2)]" : "text-slate-700 hover:bg-slate-100"
              }`
            }
          >
            {({ isActive }) => (
              <>
                <span
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-xl transition ${
                    isActive
                      ? "bg-white text-brand-700 shadow-[0_6px_16px_rgba(8,24,36,0.12)]"
                      : "bg-slate-100 text-inherit group-hover:bg-white"
                  }`}
                >
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <button type="button" className="btn-muted mt-4 w-full justify-center" onClick={onLogout}>
        <LogOut size={16} />
        <span>Sign Out</span>
      </button>
    </div>
  );
}

function ShellLayout() {
  const { user, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const location = useLocation();
  // Field roles (collectors and LAS) get the phone layout: bottom navigation and a compact top bar.
  const isCollectorMobileNav = user?.role === "staff" || user?.role === "las";
  useActivityTracking(location.pathname, Boolean(user));
  // Action Taken categories come from Settings; subscribing re-renders the pages when they load or change.
  useRemarkCategories();
  useEffect(() => { if (user) void loadRemarkCategories(); }, [user?.id]);

  const navItems = useMemo(
    () => NAV_ITEMS.filter((item) => item.visible(user?.role)),
    [user?.role]
  );

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  function handleLogout() {
    setLogoutConfirmOpen(true);
  }

  const mobileWorkspaceLabel =
    user?.role === "super_admin"
      ? "Super Admin Workspace"
      : user?.role === "branch_admin"
        ? "Branch Admin Workspace"
        : user?.role === "las" ? "Loan Account Specialist" : "Collector";

  return (
    <div className={`app-shell ${isCollectorMobileNav ? "field-shell" : ""}`}>
      <ConfirmDialog
        open={logoutConfirmOpen}
        tone="warning"
        title="Sign out of your session?"
        description="You can sign back in anytime using your account credentials."
        confirmLabel="Sign Out"
        cancelLabel="Stay Signed In"
        onCancel={() => setLogoutConfirmOpen(false)}
        onConfirm={() => {
          setLogoutConfirmOpen(false);
          logout();
        }}
      />
      <div className="app-grid">
        <aside className="side-panel hidden lg:block lg:sticky lg:top-0 lg:h-screen">
          <WorkspaceSidebar
            username={user ? displayName(user) : undefined}
            role={user?.role}
            navItems={navItems}
            onLogout={handleLogout}
          />
        </aside>

        <AnimatePresence>
          {!isCollectorMobileNav && mobileOpen && (
            <>
              <motion.button
                type="button"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 z-[90] bg-slate-900/55 backdrop-blur-sm lg:hidden"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
              />
              <motion.aside
                initial={{ opacity: 0, x: -24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.18 }}
                className="fixed left-3 top-3 z-[95] h-[calc(100vh-1.5rem)] w-[min(78vw,300px)] lg:hidden"
              >
                <div className="relative h-full">
                  <div className="absolute right-3 top-3 z-10">
                    <button
                      type="button"
                      className="btn-muted h-8 w-8 rounded-lg p-0"
                      onClick={() => setMobileOpen(false)}
                      aria-label="Close menu"
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <SimpleMobileSidebar
                    username={user ? displayName(user) : undefined}
                    role={user?.role}
                    navItems={navItems}
                    onLogout={handleLogout}
                    onNavigate={() => setMobileOpen(false)}
                  />
                </div>
              </motion.aside>
            </>
          )}
        </AnimatePresence>

        <section className="content-panel pb-24 lg:pb-6">
          {isCollectorMobileNav ? (
            <header className="mobile-shell-bar field-top-bar lg:hidden">
              {/* Solid and edge to edge, so the page scrolls under it without showing through. */}
              <SystemLogo className="h-10 w-10" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-900">{user ? displayName(user) : "User"}</p>
                <p className="text-xs font-semibold text-slate-600">{mobileWorkspaceLabel}</p>
              </div>
              <button type="button" className="btn-muted h-11 w-11 shrink-0 p-0" onClick={handleLogout} aria-label="Sign out" title="Sign out">
                <LogOut size={18} aria-hidden="true" />
              </button>
            </header>
          ) : (
            <div className="mobile-shell-bar mobile-shell-bar-sticky lg:hidden">
              <button type="button" className="btn-muted h-9 w-9 p-0" onClick={() => setMobileOpen(true)} aria-label="Open menu">
                <Menu size={16} />
              </button>
              <div className="min-w-0 flex-1 text-center">
                <p className="truncate text-sm font-semibold text-slate-900">{user ? displayName(user) : "Admin"}</p>
                <p className="text-xs uppercase tracking-wide text-slate-500">{mobileWorkspaceLabel}</p>
              </div>
              <SystemLogo className="h-9 w-9" />
            </div>
          )}

          <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.24 }}>
            <Routes>
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/borrowers" element={<BorrowersPage />} />
              <Route path="/today" element={<TodayPage />} />
              <Route
                path="/branch"
                element={
                  <ProtectedRoute roles={["las"]}>
                    <BranchPage />
                  </ProtectedRoute>
                }
              />
              <Route path="/loans" element={<LoansPage />} />
              <Route path="/collector-history" element={<CollectorHistoryPage />} />
              <Route
                path="/staff"
                element={
                  <ProtectedRoute roles={["super_admin", "branch_admin"]}>
                    <StaffPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/branches"
                element={
                  <ProtectedRoute roles={["super_admin"]}>
                    <BranchesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/settings"
                element={
                  <ProtectedRoute roles={["super_admin"]}>
                    <SettingsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/activity-log"
                element={
                  <ProtectedRoute roles={["super_admin"]}>
                    <ActivityLogPage />
                  </ProtectedRoute>
                }
              />
              <Route path="/loan-details/:loanId" element={<LoanDetailsPage />} />
              <Route path="/reports/overdue" element={<OverdueReportPage />} />
              <Route
                path="/settled"
                element={
                  <ProtectedRoute roles={["super_admin", "branch_admin", "las"]}>
                    <SettledAccountsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/reports"
                element={
                  <ProtectedRoute roles={["super_admin", "branch_admin"]}>
                    <ReportsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/analytics"
                element={
                  <ProtectedRoute roles={["super_admin", "branch_admin"]}>
                    <AnalyticsPage />
                  </ProtectedRoute>
                }
              />
            </Routes>
          </motion.div>
        </section>

        {isCollectorMobileNav && <MobileBottomNav navItems={navItems} pathname={location.pathname} />}
      </div>
    </div>
  );
}

function RootRedirect() {
  const { user } = useAuth();
  return <Navigate to={user ? homePath(user.role) : "/login"} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="*"
        element={
          <ProtectedRoute>
            <ShellLayout />
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}
