// node ctl.mjs ROUTE [JSON]     talks to the play's control address; PLAY_PORT chooses another play
const [, , route, body] = process.argv, control = `http://127.0.0.1:${Number(process.env.PLAY_PORT ?? 8790) + 1}`
const r = await fetch(control + '/' + route, body === undefined && route === 'now' ? {} : { method: 'POST', body: body ?? '{}' })
console.log(JSON.stringify(await r.json(), null, 1))
