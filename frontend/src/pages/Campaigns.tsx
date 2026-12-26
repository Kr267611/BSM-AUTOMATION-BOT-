import { useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import type { CampaignCounts, CampaignRow, CampaignStatus } from "../../../shared/api.ts";
import { api } from "../api.ts";
import { silk, Stripes, UNDYED } from "../cloth.tsx";
import { useMay } from "../session.ts";
import { Button, Empty, ErrorNote, Loading, plural, useLoad, useRepeat, when } from "../ui.tsx";

const LOOKS: Record<CampaignStatus, string> = { Draft: "", Scheduled: "badge-Cold", Running: "badge-Warm", Paused: "badge-Stop", Done: "badge-on", Stopped: "" };
const NAMES: Partial<Record<CampaignStatus, string>> = { Running: "Sending", Done: "Sent" };
export const CampaignBadge = ({ status }: { status: CampaignStatus }) => <span className={`badge ${LOOKS[status]}`}>{NAMES[status] ?? status}</span>;

/** How far each message got. The five stripes together are all receivers. */
export function reach(c: CampaignCounts): { name: string; count: number; colour: string }[] {
  return [
    { name: "Read", count: c.read, colour: silk(4) }, { name: "Delivered, not read", count: c.delivered - c.read, colour: silk(1) }, { name: "Sent, not delivered yet", count: c.sent - c.delivered, colour: silk(0) },
    { name: "Failed or left out", count: c.failed + c.skipped, colour: silk(2) }, { name: "Still to send", count: c.waiting, colour: UNDYED },
  ];
}

export function ReachCloth({ counts }: { counts: CampaignCounts }) {
  const parts = reach(counts).filter((p) => p.count > 0);
  return <div className="cloth reach" role="img" aria-label={parts.map((p) => `${p.name}: ${p.count}`).join(", ") || "Nothing sent yet"}><Stripes parts={parts.length ? parts.map((p) => ({ colour: p.colour, width: p.count })) : [{ colour: UNDYED, width: 1 }]} /></div>;
}

export const percent = (part: number, all: number) => (all ? `${Math.round((part / all) * 100)}%` : "");

export function CampaignsPage() {
  const change = useMay()("campaigns", "change");
  const go = useNavigate();
  const { data, error, reload } = useLoad(useCallback(() => api<CampaignRow[]>("GET", "/campaigns"), []));
  useRepeat(reload, 10, !!data?.some((c) => c.status === "Running" || c.status === "Scheduled"));
  return (
    <div className="page">
      <header className="page-head"><h1>Campaigns</h1>{change && <Button look="main" onClick={() => go("/campaigns/new")}><Plus size={17} aria-hidden /> New campaign</Button>}</header>
      {error && <ErrorNote retry={reload}>{error}</ErrorNote>}
      {!data ? !error && <Loading /> : data.length === 0 ? (
        <Empty title="No campaigns yet"><p>A campaign sends one approved template to many parties, now or at a time you choose, and shows who read it and who answered.</p>{change && <Button look="main" onClick={() => go("/campaigns/new")}>Plan the first campaign</Button>}</Empty>
      ) : (
        <ul className="samples">
          {data.map((c) => (
            <li key={c.id} className="sample campaign">
              <div className="sample-about">
                <h2><Link to={`/campaigns/${c.id}`}>{c.name}</Link></h2>
                <p className="row tight"><CampaignBadge status={c.status} /> <span className="muted">{c.templateName}{c.status === "Scheduled" && c.scheduledAt ? `, goes out ${when(c.scheduledAt)}` : c.startedAt ? `, ${when(c.startedAt)}` : ""}</span></p>
                {c.problem && <p className="bad">{c.problem}</p>}
              </div>
              {c.counts.total > 0 && (
                <div className="campaign-reach">
                  <ReachCloth counts={c.counts} />
                  <dl className="figures">
                    <div><dt>Receivers</dt><dd>{c.counts.total.toLocaleString("en-IN")}</dd></div>
                    {(["delivered", "read", "replied"] as const).map((k) => <div key={k}><dt>{{ delivered: "Delivered", read: "Read", replied: "Replied" }[k]}</dt><dd>{c.counts[k].toLocaleString("en-IN")} <small>{percent(c.counts[k], c.counts.total)}</small></dd></div>)}
                  </dl>
                </div>
              )}
              {c.status === "Draft" && change && <div className="sample-side"><Button onClick={() => go(`/campaigns/${c.id}`)}>Go on with it</Button></div>}
            </li>
          ))}
        </ul>
      )}
      {data && data.length === 200 && <p className="muted">These are the latest {plural(200, "campaign")}.</p>}
    </div>
  );
}
