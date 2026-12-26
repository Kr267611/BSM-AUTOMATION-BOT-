import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { createBrowserRouter, Navigate, NavLink, Outlet, RouterProvider, useLocation, useRouteError } from "react-router-dom";
import { Bot, Contact, House, KeyRound, LogOut, Menu, MessagesSquare, Plug, Users, type LucideIcon } from "lucide-react";
import type { Person } from "../../shared/api.ts";
import { api, whenLoggedOut } from "./api.ts";
import { BotsPage } from "./pages/Bots.tsx";
import { ChatsPage } from "./pages/Chats.tsx";
import { ContactsPage } from "./pages/Contacts.tsx";
import { HomePage } from "./pages/Home.tsx";
import { LoginPage } from "./pages/Login.tsx";
import { PasswordDialog } from "./pages/PasswordDialog.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { TeamPage } from "./pages/Team.tsx";
import { canBuild, Session, useSession } from "./session.ts";
import { Button, IconButton, Loading } from "./ui.tsx";

const Builder = lazy(() => import("./builder/Builder.tsx"));

const router = createBrowserRouter([{
  element: <Layout />,
  errorElement: <Crash />,
  children: [
    { path: "/", element: <HomePage /> },
    { path: "/chats/:id?", element: <ChatsPage /> },
    { path: "/contacts", element: <ContactsPage /> },
    { path: "/bots", element: <BotsPage /> },
    { path: "/bots/:id", element: <Suspense fallback={<Loading />}><Builder /></Suspense> },
    { path: "/settings", element: <SettingsPage /> },
    { path: "/team", element: <TeamPage /> },
    { path: "*", element: <Navigate to="/" replace /> },
  ],
}]);

export function App() {
  const [me, setMe] = useState<Person | null | undefined>(undefined);
  useEffect(() => {
    whenLoggedOut(() => setMe(null));
    api<Person>("GET", "/me").then(setMe, () => setMe(null));
  }, []);
  const logOut = useCallback(() => { void api("POST", "/logout").finally(() => setMe(null)); }, []);
  const session = useMemo(() => (me ? { me, logOut } : null), [me, logOut]);

  if (me === undefined) return <Loading />;
  if (!session) return <LoginPage onLogin={setMe} />;
  return <Session value={session}><RouterProvider router={router} /></Session>;
}

function Layout() {
  const { me, logOut } = useSession();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const inBuilder = pathname.startsWith("/bots/");
  useEffect(() => setOpen(false), [pathname]);

  const groups: [path: string, name: string, icon: LucideIcon, show: boolean][][] = [
    [["/", "Home", House, true]],
    [["/chats", "Chats", MessagesSquare, true], ["/contacts", "Contacts", Contact, true]],
    [["/bots", "Bots", Bot, canBuild(me)]],
    [["/settings", "Connections", Plug, canBuild(me)], ["/team", "Team", Users, me.role === "Admin"]],
  ];
  return (
    <div className={`app ${inBuilder ? "app-builder" : ""} ${open ? "menu-open" : ""}`}>
      <IconButton label="Menu" className="menu-btn" aria-expanded={open} onClick={() => setOpen(!open)}><Menu size={20} /></IconButton>
      <nav className="side" aria-label="Main">
        <div className="brand"><img src="/icon.svg" alt="" width={36} height={36} /><span>BSM Automation</span></div>
        {groups.map((g) => g.filter((i) => i[3])).filter((g) => g.length).map((g) => (
          <div key={g[0]![0]} className="side-group">
            {g.map(([path, name, Icon]) => <NavLink key={path} to={path} end={path === "/"} title={name}><Icon size={20} aria-hidden /><span>{name}</span></NavLink>)}
          </div>
        ))}
        <div className="side-me">
          <p><strong>{me.name}</strong><br />{me.role === me.name ? "" : me.role}</p>
          <div>
            <IconButton label="Change password" onClick={() => setChanging(true)}><KeyRound size={17} /></IconButton>
            <IconButton label="Log out" onClick={logOut}><LogOut size={17} /></IconButton>
          </div>
        </div>
      </nav>
      {open && <div className="shade" onClick={() => setOpen(false)} />}
      <main><Outlet /></main>
      {changing && <PasswordDialog onClose={() => setChanging(false)} />}
    </div>
  );
}

function Crash() {
  console.error(useRouteError());
  return (
    <div className="empty">
      <h1>This page stopped working</h1>
      <p>Reload it to continue. Changes you had not saved are lost.</p>
      <Button look="main" onClick={() => location.reload()}>Reload</Button>
    </div>
  );
}
