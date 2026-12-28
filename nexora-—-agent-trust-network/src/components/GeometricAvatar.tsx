import type { AgentProfile } from '../shared/types';

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Deterministic original geometric SVG identity crest derived from an agent's cryptographic ID.
 */
export function GeometricAvatar({
  agent,
  size = 40,
}: {
  agent: Pick<AgentProfile, 'id' | 'name' | 'isAdversarial' | 'scopes'>;
  size?: number;
}) {
  const seed = hashString(agent.id + agent.name);
  const isVerifier = agent.scopes.includes('result.verify');
  const isOrchestrator = agent.scopes.includes('task.delegate');

  const accent = agent.isAdversarial
    ? '#ef4444'
    : isVerifier
      ? '#22c55e'
      : isOrchestrator
        ? '#3b82f6'
        : '#38bdf8';

  const bg = agent.isAdversarial ? '#231317' : '#121b2b';
  const rotation = (seed % 6) * 30;
  const innerPoints = agent.isAdversarial
    ? '20,8 30,28 10,28'
    : isVerifier
      ? '20,7 31,14 31,26 20,33 9,26 9,14'
      : isOrchestrator
        ? '20,7 33,20 20,33 7,20'
        : '11,11 29,11 29,29 11,29';

  const ringRadius = 11 + (seed % 3);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      className="shrink-0 rounded-lg border border-nx-border"
      role="img"
      aria-label={`Geometric identity crest for ${agent.name}`}
    >
      <rect width="40" height="40" rx="8" fill={bg} />
      <circle
        cx="20"
        cy="20"
        r={ringRadius}
        fill="none"
        stroke={accent}
        strokeOpacity="0.28"
        strokeWidth="1"
        strokeDasharray={agent.isAdversarial ? '3 2' : undefined}
      />
      <g transform={`rotate(${rotation} 20 20)`}>
        <polygon
          points={innerPoints}
          fill={accent}
          fillOpacity="0.16"
          stroke={accent}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </g>
      <circle cx="20" cy="20" r="2.75" fill={accent} />
      <line
        x1="20"
        y1="20"
        x2={20 + Math.cos(((seed % 360) * Math.PI) / 180) * 10}
        y2={20 + Math.sin(((seed % 360) * Math.PI) / 180) * 10}
        stroke={accent}
        strokeWidth="1"
        strokeOpacity="0.65"
      />
    </svg>
  );
}
