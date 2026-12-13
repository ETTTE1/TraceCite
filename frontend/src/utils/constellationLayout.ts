type Point = { x: number; y: number };
type Disc = Point & { radius: number };
type Citation = {
  evidence_id: string;
  target_paper_id: string;
  citing_team: string;
};

const goldenAngle = Math.PI * (3 - Math.sqrt(5));

function offset(center: Point, angle: number, distance: number): Point {
  return { x: center.x + distance * Math.cos(angle), y: center.y + distance * Math.sin(angle) };
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function direction(from: Point, to: Point) {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

function clear(point: Disc, occupied: Disc[]) {
  return occupied.every(other =>
    (point.x - other.x) ** 2 + (point.y - other.y) ** 2 >= (point.radius + other.radius) ** 2);
}

// 最大占位半径为 84。只检查相邻网格，避免在每次尝试时遍历整张图。
function spatialIndex() {
  const cells = new Map<number, Map<number, Disc[]>>();
  const cell = (coordinate: number) => Math.floor(coordinate / 168);
  function add(p: Disc) {
    const x = cell(p.x), y = cell(p.y);
    if (!cells.has(x)) cells.set(x, new Map());
    const column = cells.get(x)!;
    if (!column.has(y)) column.set(y, []);
    column.get(y)!.push(p);
  }
  function available(p: Disc) {
    const x = cell(p.x), y = cell(p.y);
    for (let i = x - 1; i <= x + 1; i++) {
      const column = cells.get(i);
      if (!column) continue;
      for (let j = y - 1; j <= y + 1; j++) {
        const neighbors = column.get(j);
        if (neighbors && !clear(p, neighbors)) return false;
      }
    }
    return true;
  }
  return { add, available };
}

export function citingTeamMergeKey(team: string, evidenceId: string): string {
  const normalized = team.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return !normalized || /待核验|作者团队|学术研究团队/.test(team)
    ? `unresolved:${evidenceId}` : normalized;
}

// 代表作预留各自的论文空间，优先利用横向空间，并为从学者出发的连线留出通道。
function placeWorks(ids: string[], counts: Map<string, number>, origin: Point, aspect: number) {
  const works = new Map<string, Disc>();
  for (const [index, id] of ids.entries()) {
    const radius = 110 + 52 * Math.sqrt(counts.get(id) ?? 0);
    let best: Disc | undefined;
    let cost = Infinity;
    const neighbors = [...works.values()];
    let firstFit = -1;
    for (let i = 0; firstFit < 0 || i < firstFit + 72; i++) {
      const angle = -0.55 + (index + i) * goldenAngle;
      const reach = radius + 96 + (radius / 40) * i;
      const p = offset(origin, angle, reach);
      const candidate = { x: p.x * Math.max(1, aspect), y: p.y * Math.max(1, 1 / aspect), radius };
      if (!clear(candidate, neighbors)) continue;
      const overlap = neighbors.reduce((sum, other) => {
        const cosine = Math.cos(direction(origin, other) - direction(origin, candidate));
        return sum + Math.max(0, cosine - 0.15) ** 2;
      }, 0);
      const score = reach + 240 * overlap;
      if (score < cost) {
        if (firstFit < 0) firstFit = i;
        cost = score;
        best = candidate;
      }
    }
    if (!best) throw new Error("无法安排代表作位置");
    works.set(id, best);
  }
  return works;
}

// 每层预留论文间距，论文较多时向外增加层数。
function paperOffsets(count: number) {
  const points: Point[] = [];
  for (let radius = 78; points.length < count; radius += 68) {
    const step = 2 * Math.asin(31 / radius);
    const size = Math.min(count - points.length, Math.floor(5.2 / step));
    for (let i = 0; i < size; i++) {
      const angle = (i - (size - 1) / 2 + 0.06 * Math.sin(i * goldenAngle)) * step + 0.08 * Math.sin(radius);
      points.push(offset({ x: 0, y: 0 }, angle, radius));
    }
  }
  return points;
}

export function layoutConstellation(
  workIds: string[], citations: Citation[], aspect = 1.45,
  live?: { capacity: number; previous: Map<string, Point> },
) {
  const origin = { x: 0, y: 0 };
  const counts = new Map<string, number>();
  const groups = new Map<string, Citation[]>();
  for (const row of citations) {
    const key = citingTeamMergeKey(row.citing_team, row.evidence_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
    counts.set(row.target_paper_id, (counts.get(row.target_paper_id) ?? 0) + 1);
  }
  if (live) {
    if (!Number.isFinite(live.capacity) || live.capacity < 0) throw new RangeError("引用篇数必须是非负数");
    for (const id of workIds) counts.set(id, live.capacity);
  }
  const works = placeWorks(workIds, counts, origin, Math.min(1.8, Math.max(0.55, aspect)));
  const positions = new Map<string, Point>([["scholar-root", origin], ...works]);
  const occupied: Disc[] = [{ ...origin, radius: 84 }];
  for (const work of works.values()) occupied.push({ ...work, radius: 72 });
  const grid = spatialIndex();
  occupied.forEach(grid.add);

  // 回放时保留已显示的位置。新论文只需要在所属团队周围寻找空位。
  function addPoint(id: string, point: Disc) {
    occupied.push(point);
    grid.add(point);
    positions.set(id, point);
  }
  for (const [key, papers] of groups) {
    const teamId = `team:${key}`;
    const previous = live?.previous.get(teamId);
    if (!previous) continue;
    addPoint(teamId, { ...previous, radius: 41 });
    for (const paper of papers) {
      const id = `paper:${paper.evidence_id}`;
      const point = live?.previous.get(id);
      if (point) addPoint(id, { ...point, radius: 27 });
    }
  }

  // 先安排需要较大空间的团队。每个团队只占一个位置。
  const ordered = [...groups].sort(([, a], [, b]) => b.length - a.length);
  for (const [index, [key, papers]] of ordered.entries()) {
    const anchor = positions.get(`team:${key}`);
    if (anchor) {
      for (const paper of papers) {
        const id = `paper:${paper.evidence_id}`;
        if (positions.has(id)) continue;
        const bearing = direction(anchor, works.get(paper.target_paper_id)!);
        for (let attempt = 0; ; attempt++) {
          const point = { ...offset(anchor, bearing + goldenAngle * attempt, 78 + attempt * 2), radius: 27 };
          if (!grid.available(point)) continue;
          addPoint(id, point);
          break;
        }
      }
      continue;
    }
    const targets = papers.map(row => works.get(row.target_paper_id)!);
    const center = {
      x: targets.reduce((sum, p) => sum + p.x, 0) / papers.length,
      y: targets.reduce((sum, p) => sum + p.y, 0) / papers.length,
    };
    const shared = targets.some(work => work !== targets[0]);
    const labelLength = papers[0].citing_team.split(" 团队")[0].length;
    const teamRadius = 29 + Math.min(18, labelLength) * 0.65;
    const offsets = paperOffsets(papers.length);
    const orbit = distance(origin, offsets[offsets.length - 1]);
    let selected: Disc[] | undefined;
    let cost = Infinity;
    // 沿螺旋寻找整组都容得下的位置。比较连线长度，避开通往学者的主干线。
    const start = shared ? 0 : orbit + 104;
    const stride = Math.max(2, Math.sqrt(targets[0].radius) / 4);
    let firstFit = -1;
    for (let i = 0; firstFit < 0 || i < firstFit + 52; i++) {
      const angle = (index * 1.7 + i) * goldenAngle;
      const reach = start + stride * i;
      const team = { ...offset(center, angle, reach), radius: teamRadius };
      if (!grid.available(team)) continue;
      const cluster = [team];
      let score = 0;
      const bearing = direction(team, center) + 0.17 * Math.sin(index + i);
      const c = Math.cos(bearing), s = Math.sin(bearing);
      for (const [j, target] of targets.entries()) {
        const { x, y } = offsets[j];
        const paper = { x: team.x + x * c - y * s, y: team.y + x * s + y * c, radius: 27 };
        if (!grid.available(paper)) break;
        cluster.push(paper);
        const alignment = Math.cos(direction(target, paper) - direction(target, origin));
        score += distance(target, paper) + 500 * Math.max(0, alignment - 0.88);
      }
      if (cluster.length === papers.length + 1 && score < cost) {
        if (firstFit < 0) firstFit = i;
        cost = score;
        selected = cluster;
      }
    }
    if (!selected) throw new Error("无法安排引用论文位置");
    addPoint(`team:${key}`, selected[0]);
    for (const [i, paper] of papers.entries()) addPoint(`paper:${paper.evidence_id}`, selected[i + 1]);
  }

  if (live) {
    live.previous.clear();
    for (const [id, p] of positions) live.previous.set(id, { x: p.x, y: p.y });
  }
  const xs = occupied.map(p => p.x);
  const ys = occupied.map(p => p.y);
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...ys) - Math.min(...ys);
  if (live) {
    for (const work of works.values()) {
      const space = work.radius + 96;
      xs.push(work.x - space, work.x + space);
      ys.push(work.y - space, work.y + space);
    }
  }
  const fitWidth = Math.max(...xs) - Math.min(...xs);
  const fitHeight = Math.max(...ys) - Math.min(...ys);
  const middleX = Math.min(...xs) + fitWidth / 2;
  const middleY = Math.min(...ys) + fitHeight / 2;
  return { positions, width, height, fitWidth, fitHeight, middleX, middleY };
}
