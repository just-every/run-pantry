import { createFileRoute } from '@tanstack/react-router'
import { Receipts } from '../ui/receipts'

export const Route = createFileRoute('/app/receipts')({
  validateSearch: (search: Record<string, unknown>) => ({ record: typeof search.record === 'string' ? search.record : undefined }),
  component: Receipts,
})
