import { Link } from '@tanstack/react-router'
import { Action, command, useShared, type D } from './kit'
import { Icon } from './icons'

/** Why Pantry's own AI stands still, what waits meanwhile and what starts it again. `onGoOn`: the owner can end a Stop here. */
export function AiHeld({ held, waits, onGoOn }: { held: D | null; waits: string; onGoOn?: () => Promise<void> }) {
  const { state } = useShared()
  if (!held) return null
  return <div className="callout callout-warn" role="status"><Icon name="alert" /><div>
    <strong>{held.words}</strong><span>{waits}</span>
    {state.actor.can.owner && (held.by === 'stopped'
      ? onGoOn ? <Action tone="primary" run={async () => { await command('books-agent.go-on', {}); await onGoOn() }}>Let Pantry’s own AI go on</Action> : <Link to="/app/questions">Open Questions</Link>
      : held.by !== 'business' && <a href="/agents">Open Agents</a>)}
  </div></div>
}
