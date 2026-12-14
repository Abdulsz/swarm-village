import { HEROES } from './config.js';

// The selected session can change while the player is away. Only publish guilds
// for the session they explicitly chose, never for whatever replaced it.
export function construction(ctx, session) {
  if (!session || ctx.currentSession !== session) return [];
  const buildings = [];
  for (const { agent } of ctx.views.values()) {
    if (agent.sessionId !== session || !Object.hasOwn(HEROES, agent.avatar)) continue;
    // These are visual stages, not estimated completion times.
    const progress = agent.status === 'done' ? 100 : agent.status === 'spawning' ? 15 : 60;
    buildings.push({ guild: HEROES[agent.avatar].guild, progress });
    if (buildings.length === 16) break;
  }
  return buildings;
}
