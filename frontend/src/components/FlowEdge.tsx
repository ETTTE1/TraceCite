import { useEffect, useState, type CSSProperties } from "react";
import { BaseEdge, getBezierPath, type EdgeProps } from "@xyflow/react";

export interface FlowEdgeData extends Record<string, unknown> {
  isCurrent?: boolean;
  isBranch?: boolean;
  delivery?: number;
}

// 以路径长度的百分比定义尾迹，所有曲线共用同一到达时间。
const packetLayers = [
  { length: 24, width: 3, opacity: 0.19 },
  { length: 15, width: 3.2, opacity: 0.4 },
  { length: 7, width: 3.6, opacity: 0.82 },
  { length: 0.01, width: 16, opacity: 0.14 },
  { length: 0.01, width: 9, opacity: 1 },
  { length: 0.01, width: 4.5, opacity: 1, color: "white" },
];

export function FlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  data,
}: EdgeProps) {
  const [curve] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const edgeData = (data ?? {}) as FlowEdgeData;
  const isCurrent = Boolean(edgeData.isCurrent);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    // 短时间内连续入库的多篇论文共用一次传输动画。
    setSending(edgeData.delivery !== undefined);
  }, [edgeData.delivery]);

  const midY = (sourceY + targetY) / 2;
  const edgePath = edgeData.isBranch
    ? `M ${sourceX} ${sourceY} C ${sourceX + 46} ${sourceY + 12} ${sourceX + 69} ${sourceY + 9} ${sourceX + 69} ${midY}
       S ${targetX + 46} ${targetY - 12} ${targetX} ${targetY}`
    : curve;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          ...style,
          transition: "stroke 480ms ease, stroke-width 480ms ease, stroke-opacity 480ms ease",
        }}
      />
      <g
        aria-hidden="true"
        pointerEvents="none"
        className={isCurrent ? "flow-packet flow-stream" : sending ? "flow-packet" : undefined}
        opacity={0}
        fill="none"
        stroke={isCurrent ? "var(--status-active)" : "var(--status-emerald)"}
        strokeLinecap="round"
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setSending(false);
        }}
      >
        {packetLayers.map(({ length, width, opacity, color }) => (
          <path
            key={width}
            d={edgePath}
            pathLength={100}
            stroke={color}
            strokeWidth={width}
            strokeOpacity={opacity}
            strokeDasharray={`${length} 160`}
            style={{ "--tail": `${length}px` } as CSSProperties}
          />
        ))}
      </g>
    </>
  );
}
