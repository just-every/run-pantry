import { once } from 'node:events'
import { connect, createServer } from 'node:net'
import { Miniflare } from 'miniflare'

const host = '127.0.0.1'

export async function startWorker(optionsFor) {
  // Hold the public test address before starting the real Worker. Changing
  // its bindings with setOptions would release and then rebind the port.
  const connections = new Set()
  let workerPort, mf
  const listener = createServer({ noDelay: true }, socket => {
    if (!workerPort) return socket.destroy()
    const upstream = connect({ port: workerPort, host, noDelay: true })
    connections.add(socket)
    socket.on('close', () => { connections.delete(socket); upstream.destroy() })
    socket.on('error', () => upstream.destroy())
    upstream.on('close', () => socket.end())
    upstream.on('error', () => socket.destroy())
    socket.pipe(upstream).pipe(socket)
  })
  listener.listen(0, host)
  await once(listener, 'listening')

  const close = async () => {
    for (const socket of connections) socket.destroy()
    await Promise.all([new Promise(resolve => listener.close(resolve)), mf?.dispose()])
  }
  try {
    const origin = `http://${host}:${listener.address().port}`
    // Keep the public origin (and the MCP audience) while replacing the runtime.
    const restart = async beforeReady => {
      workerPort = undefined
      await mf?.dispose()
      mf = new Miniflare({ ...optionsFor(origin), host, port: 0 })
      const port = Number((await mf.ready).port)
      // No requests between retiring the previous writer and migration commit.
      await beforeReady?.(mf)
      workerPort = port
      return mf
    }
    return { mf: await restart(), origin, close, restart }
  } catch (error) {
    await close()
    throw error
  }
}
