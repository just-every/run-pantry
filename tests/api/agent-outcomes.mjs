import assert from 'node:assert/strict'

// Public facts stay empty even when the owner sees a nonzero measure.
export const incompleteFacts = {}
export const revokedApproval = { status: 200, code: 'approval_authority_lost' }
export const changedConsent = 'approval_authority_lost'
export const replacedPolicy = 'approval_authority_lost'

// A read or a hold goes ahead without arguments the tool does not declare, and
// says so in every place the caller may look. Require that exact notice, then
// return the rest of the answer so its report and privacy checks stay whole.
export function noticed(response, ...names) {
  const answer = { ...response, value: structuredClone(response.value) }, { result } = answer.value, meta = result._meta
  const notice = meta['com.runeditrun/notice']
  assert.deepEqual(notice.arguments, names.toSorted())
  for (const name of names) assert.ok(notice.message.includes(name))
  delete meta['com.runeditrun/notice']
  const [content] = result.content, text = JSON.parse(content.text)
  const field = result.isError ? 'notice' : '_notice'
  assert.equal(text[field], notice.message)
  delete text[field]
  content.text = JSON.stringify(text)
  if (!result.isError) {
    assert.equal(result.structuredContent._notice, notice.message)
    delete result.structuredContent._notice
  }
  assert.equal(JSON.stringify(answer).includes(notice.message), false)
  return answer
}
