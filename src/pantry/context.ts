import type { Bindings } from '../auth.server'
import type { Actor, Need } from './access'
import type { Data } from './core'

export type Context = { db: D1Database; env: Bindings; request: Request; actor: Actor
  /** Set while a command is only being checked: its writes never land, so it must not change anything at a provider. */
  rehearsal?: true }
export type Command = { need: Need; run: (c: Context, body: Data) => Promise<Data> }
