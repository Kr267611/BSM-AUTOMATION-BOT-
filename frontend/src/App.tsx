import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { createBrowserRouter, Navigate, NavLink, Outlet, RouterProvider, useLocation, useRouteError } from "react-router-dom";
import { Bot, Contact, History, House, IndianRupee, KeyRound, LayoutTemplate, LogOut, Megaphone, Menu, MessagesSquare, Plug, Users, Wrench, type LucideIcon } from "lucide-react";
import type { Me } from "../../shared/api.ts";
import { api, whenLoggedOut } from "./api.ts";
import { BotsPage } from "./pages/Bots.tsx";
import { CampaignEditor } from "./pages/CampaignEditor.tsx";
import { CampaignPage } from "./pages/CampaignReport.tsx";
import { CampaignsPage } from "./pages/Campaigns.tsx";
import { ChatsPage } from "./pages/Chats.tsx";
import { ComplaintsPage } from "./pages/Complaints.tsx";
import { ContactsPage } from "./pages/Contacts.tsx";
import { HomePage } from "./pages/Home.tsx";
import { ImportPage } from "./pages/ImportContacts.tsx";
import { LoginPage } from "./pages/Login.tsx";
import { PasswordDialog } from "./pages/PasswordDialog.tsx";
import { ActivityPage, CostsPage } from "./pages/Reports.tsx";
import { FieldsPage, SegmentsPage } from "./pages/Segments.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { RolesPage, TeamPage } from "./pages/Team.tsx";
import { TemplateEditorPage } from "./pages/TemplateEditor.tsx";
import { RepliesPage, TemplatesPage } from "./pages/Templates.tsx";
import { Session, useMay, useSession } from "./session.ts";
import { Button, IconButton, Loading } from "./ui.tsx";

const Builder = lazy(() => import("./builder/Builder.tsx"));

const router = createBrowserRouter([{
  element: <Layout />,
  errorElement: <Crash />,
  children: [
    { path: "/", element: <HomePage /> },
    { path: "/chats/:id?", element: <ChatsPage /> },
    { path: "/contacts", element: <ContactsPage /> },
    { path: "/contacts/import", element: <ImportPage /> },
    { path: "/contacts/segments", element: <SegmentsPage /> },
    { path: "/contacts/fields", element: <FieldsPage /> },
    { path: "/complaints/:id?", element: <ComplaintsPage /> },
    { path: "/campaigns", element: <CampaignsPage /> },
    { path: "/campaigns/new", element: <CampaignEditor known={null} /> },
    { path: "/campaigns/:id", element: <CampaignPage /> },
    { path: "/templates", element: <TemplatesPage /> },
    { path: "/templates/replies", element: <RepliesPage /> },
    { path: "/templates/new", element: <TemplateEditorPage /> },
    { path: "/templates/:id", element: <TemplateEditorPage /> },
    { path: "/bots", element: <BotsPage /> },
    { path: "/bots/:id", element: <Suspense fallback={<Loading />}><Builder /></Suspense> },
    { path: "/costs", element: <CostsPage /> },
    { path: "/activity", element: <ActivityPage /> },
    { path: "/settings", element: <SettingsPage /> },
    { path: "/team", element: <TeamPage /> },
    { path: "/team/roles", element: <RolesPage /> },
    { path: "*", element: <Navigate to="/" replace /> },
  ],
}]);

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => {
    whenLoggedOut(() => setMe(null));
    api<Me>("GET", "/me").then(setMe, () => setMe(null));
  }, []);
  const logOut = useCallback(() => { void api("POST", "/logout").finally(() => setMe(null)); }, []);
  const session = useMemo(() => (me ? { me, logOut } : null), [me, logOut]);

  if (me === undefined) return <Loading />;
  if (!session) return <LoginPage onLogin={setMe} />;
  return <Session value={session}><RouterProvider router={router} /></Session>;
}

function Layout() {
  const { me, logOut } = useSession();
  const may = useMay();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const inBuilder = pathname.startsWith("/bots/");
  useEffect(() => setOpen(false), [pathname]);

  const groups: [path: string, name: string, icon: LucideIcon, show: boolean][][] = [
    [["/", "Home", House, true]],
    [["/chats", "Chats", MessagesSquare, true], ["/contacts", "Contacts", Contact, may("contacts")], ["/complaints", "Complaints", Wrench, may("complaints")]],
    [["/campaigns", "Campaigns", Megaphone, may("campaigns")], ["/templates", "Templates", LayoutTemplate, may("templates")], ["/bots", "Bots", Bot, may("bots")]],
    [["/costs", "Costs", IndianRupee, may("costs")], ["/activity", "Activity", History, may("activity")], ["/settings", "Connections", Plug, may("connections")], ["/team", "Team", Users, me.role === "Admin"]],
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
