import { createFileRoute } from '@tanstack/react-router'
import { Connect } from '../ui/bank-connect'

export const Route = createFileRoute('/app/bank_/connect')({
  component: Connect,
  validateSearch: (search: Record<string, unknown>): { connection?: string; relink?: string; oauth_state_id?: string } => ({
    connection: typeof search.connection === 'string' ? search.connection : undefined,
    relink: typeof search.relink === 'string' ? search.relink : undefined,
    oauth_state_id: typeof search.oauth_state_id === 'string' ? search.oauth_state_id : undefined,
  }),
})
