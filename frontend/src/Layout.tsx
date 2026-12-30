import { useCallback, useEffect, useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { Bot, ChartNoAxesColumn, ChevronRight, ContactRound, KeyRound, LayoutDashboard, LayoutTemplate, LogOut, Megaphone, Menu, MessagesSquare, PanelLeft, Settings2, Wrench, type LucideIcon } from "lucide-react";
import type { Home, Me } from "../../shared/api.ts";
import { api } from "./api.ts";
import { PasswordDialog } from "./pages/PasswordDialog.tsx";
import { useMay, useSession } from "./session.ts";
import { IconButton, Initials, useLoad, useRepeat } from "./ui.tsx";

type Page = { path: string; name: string; icon?: LucideIcon; show: boolean };
type Part = { name: string; icon: LucideIcon; pages: Page[] };
type May = ReturnType<typeof useMay>;

/** Daily work: always in sight, one tap away. */
const dailyFor = (may: May): Page[] => [
  { path: "/", name: "Dashboard", icon: LayoutDashboard, show: true },
  { path: "/chats", name: "Live chat", icon: MessagesSquare, show: true },
  { path: "/contacts", name: "Contacts", icon: ContactRound, show: may("contacts") },
  { path: "/campaigns", name: "Campaigns", icon: Megaphone, show: may("campaigns") },
  { path: "/complaints", name: "Complaints", icon: Wrench, show: may("complaints") },
];
const page = (path: string, name: string, show: boolean): Page => ({ path, name, show });
const partsFor = (me: Me, may: May): Part[] => [
  { name: "Automation", icon: Bot, pages: [page("/bots", "Chatbots", may("bots")), page("/automations", "Workflows", may("workflows")), page("/automations/runs", "Run history", may("workflows"))] },
  { name: "Library", icon: LayoutTemplate, pages: [page("/templates", "Templates", may("templates")), page("/replies", "Saved replies", may("templates")), page("/contacts/segments", "Segments", may("contacts")), page("/contacts/fields", "Custom fields", may("contacts"))] },
  { name: "Reports", icon: ChartNoAxesColumn, pages: [page("/bots/analytics", "Chatbot analytics", may("bots")), page("/automations/analytics", "Workflow analytics", may("workflows")), page("/costs", "Billing", may("costs")), page("/activity", "Activity log", may("activity"))] },
  { name: "Settings", icon: Settings2, pages: [page("/whatsapp", "WhatsApp number", may("connections")), page("/connections", "Connections", may("connections")), page("/google", "Google Sheets", may("connections")), page("/triggers", "Triggers", may("connections", "change")), page("/team", "Team members", me.role === "Admin"), page("/team/roles", "Roles", me.role === "Admin")] },
];

const onPhone = () => matchMedia("(max-width: 760px)").matches;

export function Layout() {
  const { me, logOut } = useSession();
  const { pathname } = useLocation();
  const may = useMay();
  const daily = dailyFor(may).filter((p) => p.show);
  const parts = partsFor(me, may).map((p) => ({ ...p, pages: p.pages.filter((x) => x.show) })).filter((p) => p.pages.length);
  const { data: home, reload } = useLoad(useCallback(() => api<Home>("GET", "/home"), []));
  useRepeat(reload, 60);
  const waits: Record<string, number | null | undefined> = { "/chats": home?.waiting.chats, "/complaints": home?.waiting.complaints };
  const inBuilder = /^\/(bots\/(?!analytics)|automations\/(?!analytics|runs))/.test(pathname);
  // "/contacts/import" belongs to "/contacts", but "/contacts/fields" is its own page: the longest path wins.
  const here = [...daily.map((p) => ({ part: "", path: p.path, name: p.name })), ...parts.flatMap((p) => p.pages.map(({ path, name }) => ({ part: p.name, path, name })))]
    .filter(({ path }) => pathname === path || (path !== "/" && pathname.startsWith(`${path}/`))).sort((a, b) => b.path.length - a.path.length)[0];

  const [unfolded, setUnfolded] = useState<string | null>(null);
  /** The whole menu lies over the page: on a phone, or when only its icons have room. */
  const [open, setOpen] = useState(false);
  const [slim, setSlim] = useState(() => localStorage.getItem("menu") === "slim");
  const [changing, setChanging] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => { if (here?.part) setUnfolded(here.part); }, [here?.part]);

  function toggleMenu() {
    if (onPhone() || inBuilder) return setOpen(!open);
    localStorage.setItem("menu", slim ? "wide" : "slim");
    setSlim(!slim);
  }
  function choose(part: string) {
    const onlyIcons = (slim || inBuilder) && !open && !onPhone();
    if (onlyIcons) setOpen(true);
    setUnfolded(!onlyIcons && unfolded === part ? null : part);
  }
  const link = ({ path, name, icon: Icon }: Page) => (
    <Link to={path} title={name} className={here?.path === path ? "active" : ""} aria-current={here?.path === path ? "page" : undefined}>
      {Icon && <Icon size={19} aria-hidden />}<span>{name}</span>{!!waits[path] && <b aria-label={`${waits[path]} waiting`}>{waits[path]}</b>}
    </Link>
  );
  const account = (
    <button type="button" className="me-btn" popoverTarget="me" title={me.name}><Initials name={me.name} /><span><strong>{me.name}</strong><small>{me.role}</small></span></button>
  );
  return (
    <div className={`app ${slim || inBuilder ? "app-slim" : ""} ${open ? "menu-open" : ""}`}>
      <nav className="side" aria-label="Main">
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width={32} height={32} /><span>BSM Automation</span></Link>
        <ul className="daily">{daily.map((p) => <li key={p.path}>{link(p)}</li>)}</ul>
        <ul>
          {parts.map(({ name, icon: Icon, pages }) => (
            <li key={name}>
              <button type="button" title={name} aria-expanded={unfolded === name} className={here?.part === name ? "here" : ""} onClick={() => choose(name)}><Icon size={19} aria-hidden /><span>{name}</span><ChevronRight size={16} aria-hidden /></button>
              {unfolded === name && <ul>{pages.map((p) => <li key={p.path}>{link(p)}</li>)}</ul>}
            </li>
          ))}
        </ul>
        <div className="side-end">
          {account}
          <IconButton label={slim ? "Show the whole menu" : "Make the menu small"} onClick={toggleMenu}><PanelLeft size={18} /></IconButton>
        </div>
      </nav>
      {open && <div className="shade" onClick={() => setOpen(false)} />}
      <div className="body">
        {inBuilder ? <IconButton label="Menu" className="menu-btn" aria-expanded={open} onClick={toggleMenu}><Menu size={20} /></IconButton> : (
          <header className="top"><p className="crumbs"><strong>{here?.name}</strong></p>{account}</header>
        )}
        <main><Outlet /></main>
      </div>
      {!inBuilder && !/^\/chats\/./.test(pathname) && (
        <nav className="tabs" aria-label="Quick">
          {daily.slice(0, 4).map((p) => <span key={p.path}>{link(p)}</span>)}
          <button type="button" aria-expanded={open} onClick={toggleMenu}><Menu size={19} aria-hidden /><span>More</span></button>
        </nav>
      )}
      <div id="me" popover="auto" className="me-menu">
        <button type="button" popoverTarget="me" popoverTargetAction="hide" onClick={() => setChanging(true)}><KeyRound size={17} aria-hidden /> Change password</button>
        <button type="button" onClick={logOut}><LogOut size={17} aria-hidden /> Log out</button>
      </div>
      {changing && <PasswordDialog onClose={() => setChanging(false)} />}
    </div>
  );
}
