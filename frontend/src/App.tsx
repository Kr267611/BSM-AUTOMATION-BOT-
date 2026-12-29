import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { createBrowserRouter, Navigate, RouterProvider, useRouteError } from "react-router-dom";
import type { Me } from "../../shared/api.ts";
import { api, whenLoggedOut } from "./api.ts";
import { Layout } from "./Layout.tsx";
import { BotAnalyticsPage } from "./pages/BotAnalytics.tsx";
import { BotsPage } from "./pages/Bots.tsx";
import { CampaignEditor } from "./pages/CampaignEditor.tsx";
import { CampaignPage } from "./pages/CampaignReport.tsx";
import { CampaignsPage } from "./pages/Campaigns.tsx";
import { ChatsPage } from "./pages/Chats.tsx";
import { ComplaintsPage } from "./pages/Complaints.tsx";
import { ContactsPage } from "./pages/Contacts.tsx";
import { ConnectionsPage } from "./pages/Connections.tsx";
import { GoogleSheetsPage } from "./pages/GoogleSheets.tsx";
import { HomePage } from "./pages/Home.tsx";
import { ImportPage } from "./pages/ImportContacts.tsx";
import { LoginPage } from "./pages/Login.tsx";
import { MarketingPage } from "./pages/Marketing.tsx";
import { N8nPage } from "./pages/N8n.tsx";
import { ActivityPage, CostsPage } from "./pages/Reports.tsx";
import { FieldsPage, SegmentsPage } from "./pages/Segments.tsx";
import { RolesPage, TeamPage } from "./pages/Team.tsx";
import { TemplateEditorPage } from "./pages/TemplateEditor.tsx";
import { RunsPage } from "./pages/Runs.tsx";
import { RepliesPage, TemplatesPage } from "./pages/Templates.tsx";
import { TriggersPage } from "./pages/Triggers.tsx";
import { WhatsAppPage } from "./pages/WhatsApp.tsx";
import { WorkflowAnalyticsPage } from "./pages/WorkflowAnalytics.tsx";
import { WorkflowsPage } from "./pages/Workflows.tsx";
import { Session } from "./session.ts";
import { Button, Loading } from "./ui.tsx";

const Builder = lazy(() => import("./builder/Builder.tsx"));
const N8nDrawing = lazy(() => import("./builder/N8nDrawing.tsx"));

const router = createBrowserRouter([{
  element: <Layout />,
  errorElement: <Crash />,
  children: [
    { path: "/", element: <HomePage /> },
    { path: "/marketing", element: <MarketingPage /> },
    { path: "/chats/:id?", element: <ChatsPage /> },
    { path: "/contacts", element: <ContactsPage /> },
    { path: "/contacts/import", element: <ImportPage /> },
    { path: "/contacts/segments", element: <SegmentsPage /> },
    { path: "/contacts/fields", element: <FieldsPage /> },
    { path: "/complaints/:id?", element: <ComplaintsPage /> },
    { path: "/replies", element: <RepliesPage /> },
    { path: "/triggers", element: <TriggersPage /> },
    { path: "/campaigns", element: <CampaignsPage /> },
    { path: "/campaigns/new", element: <CampaignEditor known={null} /> },
    { path: "/campaigns/:id", element: <CampaignPage /> },
    { path: "/templates", element: <TemplatesPage /> },
    { path: "/templates/new", element: <TemplateEditorPage /> },
    { path: "/templates/:id", element: <TemplateEditorPage /> },
    { path: "/bots", element: <BotsPage /> },
    { path: "/bots/analytics", element: <BotAnalyticsPage /> },
    { path: "/bots/:id", element: <Suspense fallback={<Loading />}><Builder kind="bot" /></Suspense> },
    { path: "/automations", element: <WorkflowsPage /> },
    { path: "/automations/analytics", element: <WorkflowAnalyticsPage /> },
    { path: "/automations/runs", element: <RunsPage /> },
    { path: "/automations/:id", element: <Suspense fallback={<Loading />}><Builder kind="workflow" /></Suspense> },
    { path: "/connections", element: <ConnectionsPage /> },
    { path: "/n8n", element: <N8nPage /> },
    { path: "/n8n/:id", element: <Suspense fallback={<Loading />}><N8nDrawing /></Suspense> },
    { path: "/costs", element: <CostsPage /> },
    { path: "/activity", element: <ActivityPage /> },
    { path: "/whatsapp", element: <WhatsAppPage /> },
    { path: "/google", element: <GoogleSheetsPage /> },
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
