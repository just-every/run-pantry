import { createFileRoute } from '@tanstack/react-router'
import { Receipts } from '../ui/receipts'

export const Route = createFileRoute('/app/receipts')({
  validateSearch: (search: Record<string, unknown>): { record?: string } =>
    typeof search.record === 'string' ? { record: search.record } : {},
  component: Receipts,
})
