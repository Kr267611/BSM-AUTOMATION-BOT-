import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow, type Connection, type FinalConnectionState } from "@xyflow/react";
import { ArrowLeft, CircleAlert, CircleCheck, Plus, Smartphone, Undo2, X } from "lucide-react";
import { Link, useBlocker, useParams } from "react-router-dom";
import type { BotFull, PersonName } from "../../../shared/api.ts";
import { boxTitle, outputsOf, validateFlow, type Box, type BoxType, type Problem } from "../../../shared/flow.ts";
import { api, ApiFailure } from "../api.ts";
import { useMay } from "../session.ts";
import { Button, Dialog, ErrorNote, IconButton, Loading, messageOf, plural, Toggle, useLoad } from "../ui.tsx";
import { AddMenu } from "./AddMenu.tsx";
import { BoxCard, ThreadLine } from "./BoxCard.tsx";
import { BoxForm } from "./BoxForm.tsx";
import { dye } from "./boxInfo.ts";
import { Canvas, connect, freeSpot, newBox, newId, nextNo, nodeOf, prune, toFlow, toNodes, toThreads, type BoxNode, type CanvasTools, type From, type Thread } from "./canvas.ts";
import { TestPhone } from "./TestPhone.tsx";

const nodeTypes = { box: BoxCard };
const edgeTypes = { thread: ThreadLine };
const FIT = { padding: "24px", maxZoom: 1 } as const;

export default function BuilderPage() {
  const { id } = useParams();
  const { data, error, reload } = useLoad(useCallback(() => Promise.all([api<BotFull>("GET", `/bots/${id}`), api<PersonName[]>("GET", "/team/names")]), [id]));
  if (error) return <div className="page"><ErrorNote retry={reload}>{error}</ErrorNote><p><Link to="/bots">Back to bots</Link></p></div>;
  if (!data) return <Loading />;
  return <ReactFlowProvider key={id}><Builder first={data[0]} people={data[1]} /></ReactFlowProvider>;
}

type Snapshot = { nodes: BoxNode[]; threads: Thread[]; reason: string };

function Builder({ first, people }: { first: BotFull; people: PersonName[] }) {
  const change = useMay()("bots", "change");
  const [name, setName] = useState(first.name);
  const [active, setActive] = useState(first.active);
  const [version, setVersion] = useState(first.version);
  const [nodes, setNodes, onNodesChange] = useNodesState<BoxNode>(toNodes(first.flow));
  const [threads, setThreads, onThreadsChange] = useEdgesState<Thread>(toThreads(first.flow));
  const [saved, setSaved] = useState(() => JSON.stringify([first.name, toFlow(toNodes(first.flow), toThreads(first.flow))]));
  const [past, setPast] = useState<Snapshot[]>([]);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; from: From | null; position: { x: number; y: number } | null } | null>(null);
  const [testing, setTesting] = useState(false);
  const [waitingAt, setWaitingAt] = useState<string | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The box to bring into view; always centred when the person asked for it. */
  const [lookAt, setLookAt] = useState<{ id: string; centre: boolean } | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, getViewport, setViewport, getNode } = useReactFlow<BoxNode, Thread>();

  const flow = useMemo(() => toFlow(nodes, threads), [nodes, threads]);
  const problems = useMemo(() => validateFlow(flow), [flow]);
  const errors = problems.filter((p) => p.level === "error").length;
  const dyes = useMemo(() => dye(flow), [flow]);
  // Whoever may only look can move things and test, but has nothing to save.
  const dirty = change && saved !== JSON.stringify([name, flow]);
  const chosen = nodes.filter((n) => n.selected);
  const selected = chosen.length === 1 ? chosen[0]!.data.box : null;

  /** Remembers the drawing before a change. Typing in one box counts as one change. */
  const remember = useCallback((reason: string) => {
    setMessage(null);
    setPast((p) => (reason.startsWith("edit:") && p.at(-1)?.reason === reason ? p : [...p.slice(-49), { nodes, threads, reason }]));
  }, [nodes, threads]);
  const undo = useCallback(() => {
    const last = past.at(-1);
    if (!last) return;
    setNodes(last.nodes);
    setThreads(last.threads);
    setPast(past.slice(0, -1));
  }, [past, setNodes, setThreads]);

  const select = useCallback((id: string | null) => setNodes((all) => all.map((n) => (!!n.selected === (n.id === id) ? n : { ...n, selected: n.id === id }))), [setNodes]);
  const show = useCallback((id: string) => { select(id); setLookAt({ id, centre: true }); }, [select]);
  // Runs after the side panel has opened, so that the panel does not cover the box.
  useEffect(() => {
    const node = lookAt && nodes.find((n) => n.id === lookAt.id);
    if (!node?.measured?.width || !node.measured.height) return;
    setLookAt(null);
    const { clientWidth, clientHeight } = canvas.current!;
    const view = getViewport();
    const zoom = lookAt!.centre ? 1 : view.zoom;
    const width = node.measured.width * zoom, height = node.measured.height * zoom;
    const x = node.position.x * zoom, y = node.position.y * zoom;
    const inside = x + view.x > 20 && y + view.y > 20 && x + width + view.x < clientWidth - 40 && y + height + view.y < clientHeight - 20;
    if (!lookAt!.centre && inside) return;
    void setViewport({ x: clientWidth / 2 - x - width / 2, y: clientHeight / 2 - y - height / 2, zoom }, { duration: 250 });
  }, [lookAt, nodes, getViewport, setViewport]);

  const add = useCallback((box: Box, from: From | null) => {
    remember("add");
    setNodes((all) => [...all.map((n) => ({ ...n, selected: false })), { ...nodeOf(box), selected: true }]);
    if (from) setThreads((all) => connect(all, from, box.id));
    setLookAt({ id: box.id, centre: false });
  }, [remember, setNodes, setThreads]);

  function pick(type: BoxType) {
    if (!menu) return;
    let { from, position } = menu;
    const single = !from && selected ? outputsOf(selected) : [];
    if (single.length === 1 && !threads.some((t) => t.source === selected!.id)) from = { source: selected!.id, sourceHandle: single[0]!.id };
    const source = from && getNode(from.source);
    const frame = canvas.current!.getBoundingClientRect();
    position ??= source ? { x: source.position.x + 340, y: source.position.y } : screenToFlowPosition({ x: frame.left + frame.width / 2 - 130, y: frame.top + frame.height / 3 });
    add(newBox(type, nodes, freeSpot(nodes, position)), from);
    setMenu(null);
  }
  const menuAt = (x: number, y: number) => {
    const frame = canvas.current!.getBoundingClientRect();
    return { x: x - frame.left, y: y - frame.top };
  };

  function dropped(e: MouseEvent | TouchEvent, state: FinalConnectionState) {
    if (state.toNode || !state.fromNode || state.fromHandle?.type !== "source") return;
    const { clientX: x, clientY: y } = "changedTouches" in e ? e.changedTouches[0]! : e;
    setMenu({ at: menuAt(x, y), from: { source: state.fromNode.id, sourceHandle: state.fromHandle.id ?? "next" }, position: screenToFlowPosition({ x, y: y - 20 }) });
  }

  const tools = useMemo((): CanvasTools => ({
    problems: Map.groupBy(problems.filter((p) => p.boxId), (p) => p.boxId!),
    waitingAt,
    people,
    titleOf: (id) => { const b = flow.boxes.find((x) => x.id === id); return b ? boxTitle(b) : null; },
    connected: new Set(threads.map((t) => `${t.source}:${t.sourceHandle}`)),
    dyes: dyes.boxes,
    addAfter: (from, at) => setMenu({ at: menuAt(at.x + 12, at.y - 40), from, position: null }),
    copy: (id) => {
      const n = nodes.find((x) => x.id === id);
      if (n) add({ ...structuredClone(n.data.box), id: newId(), no: nextNo(nodes), position: freeSpot(nodes, { x: n.position.x + 30, y: n.position.y + 60 }) }, null);
    },
    remove: (id) => {
      remember("remove");
      setNodes((all) => all.filter((n) => n.id !== id));
      setThreads((all) => all.filter((t) => t.source !== id && t.target !== id));
    },
    cut: (id) => { remember("cut"); setThreads((all) => all.filter((t) => t.id !== id)); },
  }), [problems, dyes, waitingAt, people, flow, threads, nodes, add, remember, setNodes, setThreads]);

  const coloured = useMemo(() => threads.map((t): Thread => ({ ...t, data: dyes.lineOf({ ...t, sourceHandle: t.sourceHandle ?? "next" }) })), [threads, dyes]);

  function link(from: From, target: string | null) { remember("line"); setThreads((all) => connect(all, from, target)); }

  function edit(box: Box, data: Box["data"]) {
    remember(`edit:${box.id}`);
    const next = { ...box, data } as Box;
    setNodes((all) => all.map((n) => (n.id === box.id ? { ...n, data: { box: next } } : n)));
    setThreads((all) => prune(all, next));
  }

  const save = useCallback(async (): Promise<boolean> => {
    setBusy(true);
    try {
      const bot = await api<BotFull>("PUT", `/bots/${first.id}`, { name, flow, version });
      setVersion(bot.version);
      setSaved(JSON.stringify([name, flow]));
      setMessage({ text: active ? "Saved. The bot already uses it." : "Saved.", bad: false });
      return true;
    } catch (e) {
      setMessage({ text: messageOf(e), bad: true });
      if (e instanceof ApiFailure && e.problems.length) setShowProblems(true);
      return false;
    } finally { setBusy(false); }
  }, [first.id, name, flow, version, active]);

  async function switchTo(on: boolean) {
    if (on && errors) { setShowProblems(true); setMessage({ text: `Fix ${plural(errors, "problem")} first.`, bad: true }); return; }
    if (on && dirty && !(await save())) return;
    setBusy(true);
    try {
      setActive((await api<BotFull>("POST", `/bots/${first.id}/active`, { active: on })).active);
      setMessage({ text: on ? "The bot is on." : "The bot is off.", bad: false });
    } catch (e) { setMessage({ text: messageOf(e), bad: true }); }
    setBusy(false);
  }

  useEffect(() => {
    if (!message || message.bad) return;
    const t = setTimeout(() => setMessage(null), 4000);
    return () => clearTimeout(t);
  }, [message]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return;
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, select");
      if (e.key === "s") { e.preventDefault(); if (!busy && change) void save(); }
      if (e.key === "z" && !typing) { e.preventDefault(); undo(); }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [save, undo, busy, change]);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  return (
    <div className="builder">
      <header className="bar">
        <Link to="/bots" className="icon-btn" aria-label="Back to bots"><ArrowLeft size={19} /></Link>
        <input className="bot-name" aria-label="Bot name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        <Button look="quiet" className={errors ? "bad" : problems.length ? "warn" : "good"} aria-expanded={showProblems} disabled={!problems.length} onClick={() => setShowProblems(!showProblems)}>
          {problems.length > 0 ? <CircleAlert size={16} /> : <CircleCheck size={16} />} {errors ? plural(errors, "problem") : problems.length ? plural(problems.length, "warning") : "No problems"}
        </Button>
        <IconButton label="Undo" disabled={!past.length} onClick={undo}><Undo2 size={18} /></IconButton>
        <Button aria-pressed={testing} onClick={() => setTesting(!testing)}><Smartphone size={16} /> Test</Button>
        {change && <Button look="main" disabled={!dirty || !name.trim()} busy={busy} onClick={save}>{dirty ? "Save" : "Saved"}</Button>}
        <span className="live">{change && <Toggle on={active} busy={busy} label={active ? "Bot is on" : "Bot is off"} onChange={switchTo} />}{active ? "On" : "Off"}</span>
      </header>

      <div className="stage" ref={canvas}>
        <Canvas value={tools}>
          <ReactFlow
            nodes={nodes} edges={coloured} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
            onNodesChange={onNodesChange} onEdgesChange={onThreadsChange}
            onConnect={(c: Connection) => link({ source: c.source, sourceHandle: c.sourceHandle ?? "next" }, c.target)}
            onConnectEnd={dropped} isValidConnection={(c) => c.source !== c.target}
            onNodeDragStart={() => remember("move")} onBeforeDelete={async () => { remember("remove"); return true; }}
            connectOnClick={false} connectionRadius={40} deleteKeyCode={["Delete", "Backspace"]}
            minZoom={0.15} maxZoom={1.6} fitView fitViewOptions={FIT}
          >
            {/* Point paper, on which weavers draw a pattern before it goes to the loom. */}
            <Background id="fine" variant={BackgroundVariant.Lines} gap={16} />
            <Background id="bold" className="bold" variant={BackgroundVariant.Lines} gap={128} />
            <Controls fitViewOptions={FIT} showInteractive={false} position="bottom-left" />
            {nodes.length > 12 && <MiniMap pannable zoomable position="bottom-right" />}
          </ReactFlow>
        </Canvas>
        <Button look="main" className="add-box" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ at: menuAt(r.left, r.bottom + 6), from: null, position: null }); }}><Plus size={17} /> Add box</Button>
        {menu && <AddMenu at={menu.at} onPick={pick} onClose={() => setMenu(null)} />}
        {showProblems && problems.length > 0 && <Problems list={problems} titleOf={tools.titleOf} onShow={show} onClose={() => setShowProblems(false)} />}
        {message && <div className={`toast ${message.bad ? "toast-bad" : ""}`} role={message.bad ? "alert" : "status"}><span>{message.text}</span><IconButton label="Close" onClick={() => setMessage(null)}><X size={15} /></IconButton></div>}
      </div>

      {testing ? <aside className="panel"><TestPhone flow={flow} onWaiting={setWaitingAt} onClose={() => setTesting(false)} /></aside>
        : selected && (
          <aside className="panel" aria-label="Selected box">
            <IconButton label="Close" className="panel-close" onClick={() => select(null)}><X size={18} /></IconButton>
            <BoxForm key={selected.id} box={selected} flow={flow} problems={tools.problems.get(selected.id) ?? []} people={people} onChange={(data) => edit(selected, data)} onConnect={link} onShow={show} />
          </aside>
        )}

      {blocker.state === "blocked" && (
        <Dialog title="Leave without saving?" onClose={() => blocker.reset()}>
          <p>Your changes to this bot are not saved.</p>
          <div className="row">
            <Button look="main" onClick={async () => { if (await save()) blocker.proceed(); else blocker.reset(); }}>Save and leave</Button>
            <Button look="danger" onClick={() => blocker.proceed()}>Leave without saving</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Problems({ list, titleOf, onShow, onClose }: { list: Problem[]; titleOf: (id: string) => string | null; onShow: (id: string) => void; onClose: () => void }) {
  return (
    <div className="problem-list" role="region" aria-label="Problems">
      <header><h2>Before this bot can be on</h2><IconButton label="Close" onClick={onClose}><X size={16} /></IconButton></header>
      <ul>
        {[...list].sort((a, b) => a.level.localeCompare(b.level)).map((p, i) => (
          <li key={i}>
            <button type="button" disabled={!p.boxId} onClick={() => p.boxId && onShow(p.boxId)}>
              <strong className={p.level === "error" ? "bad" : "warn"}>{(p.boxId && titleOf(p.boxId)) ?? "Bot"}</strong><span>{p.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
