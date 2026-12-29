import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Bot, ChevronRight, ContactRound, KeyRound, LayoutDashboard, LogOut, Megaphone, Menu, RadioTower, Settings2, Workflow, type LucideIcon } from "lucide-react";
import type { Me } from "../../shared/api.ts";
import { PasswordDialog } from "./pages/PasswordDialog.tsx";
import { useMay, useSession } from "./session.ts";
import { IconButton, Initials } from "./ui.tsx";

type Part = { name: string; icon: LucideIcon; pages: [path: string, name: string, show: boolean][] };

const partsFor = (me: Me, may: ReturnType<typeof useMay>): Part[] => [
  { name: "Dashboard", icon: LayoutDashboard, pages: [["/", "Dashboard", true]] },
  { name: "Marketing", icon: Megaphone, pages: [["/marketing", "Marketing", may("campaigns")]] },
  { name: "Channels", icon: RadioTower, pages: [["/whatsapp", "WhatsApp number", may("connections")], ["/templates", "Templates", may("templates")], ["/costs", "Billing", may("costs")]] },
  { name: "CRM", icon: ContactRound, pages: [
    ["/chats", "Live chat", true], ["/contacts", "Contacts", may("contacts")], ["/contacts/fields", "Custom fields", may("contacts")], ["/contacts/segments", "Segments", may("contacts")],
    ["/campaigns", "Bulk campaigns", may("campaigns")], ["/replies", "Saved replies", may("templates")], ["/complaints", "Complaints", may("complaints")], ["/triggers", "Triggers", may("connections", "change")],
  ] },
  { name: "Chatbots", icon: Bot, pages: [["/bots", "Chatbots", may("bots")], ["/bots/analytics", "Analytics", may("bots")]] },
  { name: "Automations", icon: Workflow, pages: [["/automations", "Workflows", may("workflows")], ["/connections", "Connections", may("connections")], ["/automations/analytics", "Analytics", may("workflows")], ["/automations/runs", "Run history", may("workflows")]] },
  { name: "Workspace", icon: Settings2, pages: [["/team", "Team members", me.role === "Admin"], ["/team/roles", "Roles", me.role === "Admin"], ["/google", "Google Sheets", may("connections")], ["/activity", "Activity log", may("activity")]] },
];

const onPhone = () => matchMedia("(max-width: 760px)").matches;

export function Layout() {
  const { me, logOut } = useSession();
  const { pathname } = useLocation();
  const parts = partsFor(me, useMay()).map((p) => ({ ...p, pages: p.pages.filter((x) => x[2]) })).filter((p) => p.pages.length);
  const inBuilder = /^\/(bots\/(?!analytics)|automations\/(?!analytics|runs)|n8n\/)/.test(pathname);
  // "/contacts/import" belongs to "/contacts", but "/contacts/fields" is its own page: the longest path wins.
  const here = parts.flatMap((p) => p.pages.map(([path, name]) => ({ part: p.name, path, name })))
    .filter(({ path }) => pathname === path || (path !== "/" && pathname.startsWith(`${path}/`))).sort((a, b) => b.path.length - a.path.length)[0];

  const [unfolded, setUnfolded] = useState<string | null>(null);
  /** The whole menu lies over the page: on a phone, or when only its icons have room. */
  const [open, setOpen] = useState(false);
  const [slim, setSlim] = useState(() => localStorage.getItem("menu") === "slim");
  const [changing, setChanging] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => { if (here) setUnfolded(here.part); }, [here?.part]);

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
  return (
    <div className={`app ${slim || inBuilder ? "app-slim" : ""} ${open ? "menu-open" : ""}`}>
      <nav className="side" aria-label="Main">
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width={36} height={36} /><span>BSM Automation</span></Link>
        <ul>
          {parts.map(({ name, icon: Icon, pages }) => (
            <li key={name}>
              {pages.length === 1 && pages[0]![1] === name ? <NavLink to={pages[0]![0]} end title={name}><Icon size={20} aria-hidden /><span>{name}</span></NavLink> : (
                <>
                  <button type="button" title={name} aria-expanded={unfolded === name} className={here?.part === name ? "here" : ""} onClick={() => choose(name)}><Icon size={20} aria-hidden /><span>{name}</span><ChevronRight size={17} aria-hidden /></button>
                  {unfolded === name && <ul>{pages.map(([path, page]) => <li key={path}><Link to={path} className={here?.path === path ? "active" : ""} aria-current={here?.path === path ? "page" : undefined}>{page}</Link></li>)}</ul>}
                </>
              )}
            </li>
          ))}
        </ul>
      </nav>
      {open && <div className="shade" onClick={() => setOpen(false)} />}
      <div className="body">
        {inBuilder ? <IconButton label="Menu" className="menu-btn" aria-expanded={open} onClick={toggleMenu}><Menu size={20} /></IconButton> : (
          <header className="top">
            <IconButton label="Menu" aria-expanded={onPhone() ? open : !slim} onClick={toggleMenu}><Menu size={21} /></IconButton>
            <p className="crumbs">{here && here.part !== here.name && <><span>{here.part}</span><ChevronRight size={15} aria-hidden /></>}<strong>{here?.name}</strong></p>
            <button type="button" className="me-btn" popoverTarget="me"><Initials name={me.name} /><span><strong>{me.name}</strong><small>{me.role}</small></span></button>
            <div id="me" popover="auto" className="me-menu">
              <button type="button" popoverTarget="me" popoverTargetAction="hide" onClick={() => setChanging(true)}><KeyRound size={17} aria-hidden /> Change password</button>
              <button type="button" onClick={logOut}><LogOut size={17} aria-hidden /> Log out</button>
            </div>
          </header>
        )}
        <main><Outlet /></main>
      </div>
      {changing && <PasswordDialog onClose={() => setChanging(false)} />}
    </div>
  );
}
