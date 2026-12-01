export async function confirmPlaid({ view, command }) {
  const { disclosureVersion } = await view('bank/feeds')
  return command('feed.link-token', { disclosureVersion })
}

export async function connectPlaid(api, body) {
  const { confirmationId } = await confirmPlaid(api)
  return api.command('feed.connect', { ...body, confirmationId })
}
