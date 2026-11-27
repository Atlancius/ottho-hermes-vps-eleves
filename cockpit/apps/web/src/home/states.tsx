import { agentStateOf } from "../components/Avatar";
import type { Agent, AgentState } from "../types";
import { AGENT_STATE_LABEL, cx } from "../util";

export function countStates(agents: Agent[]): Record<AgentState, number> {
  const c: Record<AgentState, number> = { working: 0, idle: 0, sleeping: 0, error: 0, unknown: 0 };
  for (const a of agents) c[agentStateOf(a)]++;
  return c;
}

export function StateLegend({ counts }: { counts: Record<AgentState, number> }) {
  const order: AgentState[] = ["working", "idle", "sleeping", "error", "unknown"];
  return (
    <ul className="state-legend" aria-label="Agents par état">
      {order.map((s) => (
        <li key={s} className={cx(counts[s] === 0 && "is-zero")}>
          <span className={cx("agent-dot", `st-${s}`)} aria-hidden="true" />
          {AGENT_STATE_LABEL[s]}
          <span className="tabular faint">{counts[s]}</span>
        </li>
      ))}
    </ul>
  );
}
