import type { AgentProfile, TaskRecord } from '../shared/types';

interface NetworkGraphProps {
  agents: AgentProfile[];
  latestTask: TaskRecord | null;
  onSelectAgent: (agentId: string) => void;
}

/**
 * Custom accessible SVG topology graph illustrating live registered agents,
 * owner-independence boundaries, and signed Hermes collaboration links.
 */
export function NetworkGraph({
  agents,
  latestTask,
  onSelectAgent,
}: NetworkGraphProps) {
  const legit = agents.filter((a) => !a.isAdversarial);

  // Assign clean deterministic coordinates inside 760x320 viewBox by capability role
  const orchestrators = legit.filter((a) => a.scopes.includes('task.delegate'));
  const researchers = legit.filter(
    (a) => a.scopes.includes('evidence.extract') && !a.scopes.includes('task.delegate')
  );
  const verifiers = legit.filter(
    (a) => a.scopes.includes('result.verify') && !a.scopes.includes('task.delegate')
  );

  const posMap = new Map<string, { x: number; y: number; lane: string }>();

  orchestrators.forEach((a, i) => {
    posMap.set(a.id, { x: 145, y: 155 + (i - (orchestrators.length - 1) / 2) * 90, lane: 'Orchestrator' });
  });
  researchers.forEach((a, i) => {
    posMap.set(a.id, { x: 380, y: 120 + i * 95, lane: 'Research' });
  });
  verifiers.forEach((a, i) => {
    posMap.set(a.id, { x: 615, y: 120 + i * 95, lane: 'Independent Audit' });
  });

  const activeOrchId = latestTask?.assignedAgents.orchestratorId;
  const activeResId = latestTask?.assignedAgents.researcherId;
  const activeVerId = latestTask?.assignedAgents.verifierId;

  const edges: Array<{
    from: string;
    to: string;
    active: boolean;
    label: string;
  }> = [];

  if (activeOrchId && activeResId) {
    edges.push({
      from: activeOrchId,
      to: activeResId,
      active: true,
      label: 'Delegated extraction',
    });
  } else if (orchestrators[0] && researchers[0]) {
    edges.push({
      from: orchestrators[0].id,
      to: researchers[0].id,
      active: false,
      label: 'Eligible link',
    });
  }

  if (activeOrchId && activeVerId) {
    edges.push({
      from: activeOrchId,
      to: activeVerId,
      active: true,
      label: 'Owner-independent audit',
    });
  } else if (orchestrators[0] && verifiers[0]) {
    edges.push({
      from: orchestrators[0].id,
      to: verifiers[0].id,
      active: false,
      label: 'Independent verifier',
    });
  }

  if (activeResId && activeVerId) {
    edges.push({
      from: activeResId,
      to: activeVerId,
      active: true,
      label: 'Signed evidence',
    });
  }

  const getColor = (a: AgentProfile) => {
    if (a.status !== 'active') return '#627189';
    if (a.scopes.includes('result.verify')) return '#22c55e';
    if (a.scopes.includes('task.delegate')) return '#3b82f6';
    return '#38bdf8';
  };

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox="0 0 760 300"
        className="w-full min-w-[560px] h-auto select-none"
        role="img"
        aria-label="NEXORA agent discovery and signed collaboration topology"
      >
        <defs>
          <marker
            id="arrowActive"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#60a5fa" />
          </marker>
          <marker
            id="arrowMuted"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#33425c" />
          </marker>
        </defs>

        {/* Subtle lane regions showing trust boundaries */}
        <rect
          x="32"
          y="24"
          width="225"
          height="252"
          rx="10"
          fill="#0f1521"
          stroke="#1d2738"
          strokeDasharray="4 4"
        />
        <text x="48" y="48" fill="#627189" fontSize="11" fontFamily="IBM Plex Mono, monospace">
          ORCHESTRATION
        </text>

        <rect
          x="268"
          y="24"
          width="225"
          height="252"
          rx="10"
          fill="#0f1521"
          stroke="#1d2738"
          strokeDasharray="4 4"
        />
        <text x="284" y="48" fill="#627189" fontSize="11" fontFamily="IBM Plex Mono, monospace">
          EVIDENCE EXTRACTION
        </text>

        <rect
          x="504"
          y="24"
          width="225"
          height="252"
          rx="10"
          fill="#0f1521"
          stroke="#1d2738"
          strokeDasharray="4 4"
        />
        <text x="520" y="48" fill="#627189" fontSize="11" fontFamily="IBM Plex Mono, monospace">
          INDEPENDENT AUDIT
        </text>

        {/* Signed Collaboration Edges */}
        {edges.map((edge) => {
          const p1 = posMap.get(edge.from);
          const p2 = posMap.get(edge.to);
          if (!p1 || !p2) return null;
          const isSkipEdge = edge.from === activeOrchId && edge.to === activeVerId
            || (!activeOrchId && edge.from === orchestrators[0]?.id && edge.to === verifiers[0]?.id);
          const pathD = isSkipEdge
            ? `M ${p1.x} ${p1.y - 30} C ${p1.x + 40} 42, ${p2.x - 40} 42, ${p2.x} ${p2.y - 30}`
            : `M ${p1.x + 68} ${p1.y} Q ${(p1.x + p2.x) / 2} ${(p1.y + p2.y) / 2} ${p2.x - 68} ${p2.y}`;
          return (
            <g key={`${edge.from}-${edge.to}`}>
              <path
                d={pathD}
                fill="none"
                stroke={edge.active ? '#60a5fa' : '#33425c'}
                strokeWidth={edge.active ? 2 : 1.35}
                strokeDasharray={edge.active ? undefined : '4 4'}
                markerEnd={edge.active ? 'url(#arrowActive)' : 'url(#arrowMuted)'}
              />
            </g>
          );
        })}

        {/* Agent Nodes */}
        {legit.map((agent) => {
          const pos = posMap.get(agent.id);
          if (!pos) return null;
          const accent = getColor(agent);
          const isInLatest =
            agent.id === activeOrchId ||
            agent.id === activeResId ||
            agent.id === activeVerId;
          return (
            <g
              key={agent.id}
              transform={`translate(${pos.x - 68}, ${pos.y - 30})`}
              onClick={() => onSelectAgent(agent.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectAgent(agent.id);
                }
              }}
              tabIndex={0}
              role="button"
              aria-label={`Inspect agent ${agent.name}, status ${agent.status}, reputation ${agent.reputation}`}
              className="cursor-pointer focus:outline-none"
            >
              <rect
                width="136"
                height="60"
                rx="8"
                fill={isInLatest ? '#172236' : '#131a27'}
                stroke={isInLatest ? accent : '#27344a'}
                strokeWidth={isInLatest ? 1.5 : 1}
              />
              <circle cx="16" cy="22" r="4" fill={accent} />
              <text
                x="28"
                y="26"
                fill="#eaf0f8"
                fontSize="13"
                fontWeight="600"
                fontFamily="Plus Jakarta Sans, sans-serif"
              >
                {agent.name}
              </text>
              <text
                x="14"
                y="45"
                fill="#8b9bb4"
                fontSize="10.5"
                fontFamily="IBM Plex Mono, monospace"
              >
                {agent.status === 'active' ? `Rep ${agent.reputation}/100` : agent.status.toUpperCase()}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
