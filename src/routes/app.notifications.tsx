import { createFileRoute } from '@tanstack/react-router'
import { Notifications } from '../ui/notifications'

export const Route = createFileRoute('/app/notifications')({ component: Notifications })
