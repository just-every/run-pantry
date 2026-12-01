export async function confirmPlaid({ view, command }, body = {}) {
  const { disclosureVersion } = await view('bank/feeds')
  return command('feed.link-token', { ...body, disclosureVersion })
}

export async function connectPlaid(api, body) {
  const { confirmationId } = await confirmPlaid(api)
  return api.command('feed.connect', { ...body, confirmationId })
}
