import { useId, useRef, useState } from "react";
import { useInView } from "framer-motion";
import { Pause, Play } from "lucide-react";
import type { InvestigationBundle } from "../types/audit";
import "./citationFunnel.css";

const stages = ["实际核查", "定位并分类", "正向证据"];
const levels = [24, 72, 120];
const colors = ["#4285f4", "#149ece", "var(--status-emerald)"];

function Flow({counts}: {counts: number[]}) {
  const id = useId();
  const [top, middle, bottom] = counts.map(n => 72 * n / Math.max(1, counts[0]));
  // 每条流线在各截面保持相同的相对位置。
  function path(fraction: number) {
    const [a, b, c] = [top, middle, bottom].map(r => 80 + fraction * r);
    return `M${a} 24 C${a} 48 ${b} 48 ${b} 72 S${c} 96 ${c} 120`;
  }
  const shape = `${path(-1)} H${80+bottom} C${80+bottom} 96 ${80+middle} 96 ${80+middle} 72 S${80+top} 48 ${80+top} 24 Z`;
  return <svg viewBox="0 0 184 144" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="24" x2="0" y2="120">
        {colors.map((color, i) => <stop key={color} offset={i / 2} stopColor={color} />)}
      </linearGradient>
      <clipPath id={id + "-body"}><path d={shape} /></clipPath>
    </defs>
    {levels.map((y,i) => <path key={y} d={`M${84 + [top,middle,bottom][i]} ${y} H182`}
      stroke="var(--border-strong)" strokeDasharray="2 3" />)}
    {!!top && <g clipPath={`url(#${id}-body)`}>
      <path d={shape} fill={`url(#${id})`} opacity=".26" />
      {[-1,-.8,-.56,-.28,0,.28,.56,.8,1].map((x,i) => (
        <g key={x} fill="none" stroke={`url(#${id})`}>
          <path d={path(x)} strokeWidth={Math.abs(x) === 1 ? 4 : 1} opacity=".36" />
          <path className="citation-current" d={path(x)} pathLength="100" strokeWidth="2"
            strokeLinecap="round" style={{animationDelay: `-${i * .73}s`, animationDuration: `${2.6 + i % 3 * .4}s`}} />
        </g>
      ))}
    </g>}
    {levels.map((y,i) => {
      const radius = [top,middle,bottom][i];
      return <g key={y} fill={colors[i]}>
        {radius > 0 && <ellipse cx="80" cy={y} rx={radius} ry={Math.min(6,radius * .28)}
          fillOpacity=".46" stroke={colors[i]} strokeWidth="1.2" />}
        <circle cx="181" cy={y} r="2.4" />
      </g>;
    })}
  </svg>;
}

export function CitationFunnel({bundle, allPapers}: {
  bundle: InvestigationBundle;
  allPapers: InvestigationBundle["representativePapers"];
}) {
  const [paused, setPaused] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const visible = useInView(ref);
  const records = [...bundle.evidenceItems, ...bundle.filteredItems];
  return <div ref={ref} className="citation-funnel" data-still={paused || !visible}>
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">代表作引用漏斗</h3>
      <button type="button" className="citation-motion" onClick={() => setPaused(value => !value)}>
        {paused ? <Play size={13} /> : <Pause size={13} />}
        {paused ? "继续动画" : "暂停动画"}
      </button>
    </div>
    <div className="citation-columns">
      {bundle.representativePapers.map(rep => {
        const rows = records.filter(row => row.target_paper_id === rep.paper_id);
        const counts = [rows.length, rows.filter(row => row.valid_citation).length,
          bundle.evidenceItems.filter(row => row.target_paper_id === rep.paper_id && row.include_in_positive_summary).length];
        const index = allPapers.findIndex(p => p.paper_id === rep.paper_id);
        return <figure key={rep.paper_id}>
          <figcaption>
            <span className="font-mono-tabular">P{String(index + 1).padStart(2, "0")}</span>
            {rep.title}
          </figcaption>
          <div className="citation-chart">
            <Flow counts={counts} />
            <dl>{stages.map((label,i) => <div key={label}>
              <dt>{label}</dt><dd>{counts[i]}</dd>
            </div>)}</dl>
          </div>
        </figure>;
      })}
    </div>
  </div>;
}
