import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { providerWorker } from './provider-worker.mjs'
import { TOKEN } from './worker.mjs'
export async function searchJourney(t) {
 const mail = []
 const app = await providerWorker({ bindings: { MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-pantry-1' }, outbound: async request => {
  assert.equal(new URL(request.url).hostname, 'api.resend.com')
  mail.push(await request.json())
  return Response.json({ id: 'synthetic-pantry-' + mail.length })
 } });t.after(()=>app.close())
 const browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});t.after(()=>browser.close())
 const context=await browser.newContext()
 assert.equal((await context.request.post(app.origin+'/auth/bootstrap',{headers:{origin:app.origin},data:{token:TOKEN,displayName:'synthetic-pantry-1'},maxRedirects:0})).status(),303)
 await context.request.post(app.origin+'/setup',{headers:{origin:app.origin},form:{confirm:'yes'},maxRedirects:0})
 const cmd=async(op,data)=>{const r=await context.request.post(app.origin+'/api/pantry/command/'+op,{headers:{origin:app.origin},data});assert.equal(r.status(),200,await r.text());return r.json()}
 await cmd('entity.save',{legalName:'Synthetic pantry studio',entityType:'single-member-llc',state:'NY',fiscalYearStart:1,taxMethod:'cash',booksStart:'2026-01-01',policies:''})
 await cmd('chart.start',{})
 const state=await(await context.request.get(app.origin+'/api/pantry/state')).json(),acct=Object.fromEntries(state.accounts.map(a=>[a.code,a.id]))
 const customer=await cmd('contact.save',{kind:'customer',name:'Cedar Studio'})
 const invoice=await cmd('invoice.save-draft',{customerId:customer.id,issueDate:'2026-03-01',lines:[{description:'Brand consultation',quantity:'1',rate:'1234.56',accountId:acct['4000'],taxCode:'exempt'}]})
 const vendor=await cmd('contact.save',{kind:'vendor',name:'Pine Supplies'})
 const bank=await cmd('bank-account.save',{name:'Operating checking',institution:'Synthetic bank',accountId:acct['1000'],numberLast4:'4821',openingDate:'2026-01-01',openingBalance:'0'})
 const settings=await cmd('check.settings',{bankAccountId:bank.id,nextNumber:1047,stock:'voucher',positivePay:{name:'Synthetic format',account:'synthetic-pantry-2',columns:['number','amount','date','status'].map(field=>({field,header:field})),header:true,delimiter:',',dateFormat:'YYYY-MM-DD',amountFormat:'decimal',issueCode:'I',voidCode:'V'}})
 await cmd('check.issue',{bankAccountId:bank.id,revision:settings.revision,date:'2026-03-20',items:[{kind:'expense',contactId:vendor.id,amount:'25.00',accountId:acct['6200'],description:'Office supplies',memo:'Printer paper'}]})
 const reserveLedger = await cmd('account.save', { code: '1010', name: 'Reserve savings', type: 'asset', subtype: 'bank' })
 const reserve = await cmd('bank-account.save', { name: 'Reserve savings', institution: 'Synthetic bank', accountId: reserveLedger.id, numberLast4: '3421', openingDate: '2026-01-01', openingBalance: '0' })
 const outgoingRef = '123456780654321', incomingRef = 'FROM-OPERATING-491'
 for (const [account, fileName, description, amount, reference] of [
  [bank, 'checking.csv', 'TRANSFER TO RESERVE SAVINGS 3421', '-2100.34', outgoingRef],
  [reserve, 'reserve.csv', 'TRANSFER FROM OPERATING CHECKING 4821', '2100.34', incomingRef],
 ]) {
  await cmd('statement.import', {
   bankAccountId: account.id, fileName, confirmLast4: account.number_last4, start: '2026-04-01', end: '2026-04-30',
   opening: '0', closing: amount,
   content: `Posting Date,Description,Amount,Reference\n04/08/2026,${description},${amount},${reference}\n`,
  })
 }
 const transferQueries = [outgoingRef, incomingRef, '$2,100.34']
 const submitTransferSearch = async (page, query) => {
  await page.goto(app.origin+'/app/search')
  await page.getByText('Advanced filters', {exact:true}).click()
  await page.getByLabel('Record type', {exact:true}).selectOption({label:'Transfer'})
  await page.getByLabel('Amount, reference or words', {exact:true}).fill(query)
  await page.getByRole('button', {name:'Search records', exact:true}).click()
 }
 for(const width of [1440,390]) {
  const page=await context.newPage();await page.setViewportSize({width,height:1000});const errors=[];page.on('pageerror',e=>errors.push(String(e)))
  if (width === 1440) {
   const reads=[]
   const record=request=>{if(new URL(request.url()).pathname==='/api/pantry/search')reads.push(request.url())}
   page.on('request',record)
   await page.goto(app.origin+'/app/search')
   await page.getByRole('heading',{name:'Search your books',exact:true}).waitFor()
   assert.equal(await page.locator('input[name="q"]').count(),1)
   assert.equal(await page.locator('table').count(),0)
   assert.deepEqual(reads,[],'opening search does not request unfiltered records')
   page.off('request',record)
  }
  // Search on every screen: ⌘K at 1440 and the bar's magnifier at 390 open Find a transaction with the caret in its one box.
  await page.goto(app.origin+'/app')
  await page.getByRole('heading',{name:'Needs attention',exact:true}).waitFor()
  if(width===1440)await page.keyboard.press('ControlOrMeta+k')
  else await page.getByRole('link',{name:'Find a transaction',exact:true}).click()
  await page.waitForFunction(()=>location.pathname==='/app/search'&&document.activeElement?.getAttribute('name')==='q')
  await page.keyboard.type('$1,234.56')
  await page.keyboard.press('Enter')
  await page.getByRole('link',{name:invoice.number,exact:true}).waitFor()
  if(width===1440)assert.equal(await page.locator('input[name="q"]').count(),1)
  await page.getByRole('link',{name:invoice.number,exact:true}).click()
  await page.getByRole('heading',{name:'Transaction record',exact:true}).waitFor()
  await page.getByText('Brand consultation',{exact:true}).waitFor()
  await page.goto(app.origin+'/app/search?q=1047&type=check')
  await page.getByRole('link',{name:'1047',exact:true}).waitFor()
  await page.getByRole('link',{name:'1047',exact:true}).click()
  await page.getByText('Printer paper',{exact:true}).waitFor()
  await page.goto(app.origin+'/app/search?min=1200&max=1300')
  await page.getByRole('link',{name:invoice.number,exact:true}).waitFor()
  assert.ok(await page.getByLabel('Minimum amount',{exact:true}).isVisible())
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  // All controls on these screens are text-labelled; the shell's icons are
  // accompanied by their navigation words at both widths.
  assert.equal(await page.locator('button').evaluateAll(buttons=>buttons.filter(b=>!b.textContent.trim()).length),0)
  if(process.env.PANTRY_PROOF_DIR){await mkdir(process.env.PANTRY_PROOF_DIR,{recursive:true});await page.screenshot({path:`${process.env.PANTRY_PROOF_DIR}/search-${width}.png`,fullPage:true})}
  let journalHref
  for (const query of transferQueries) {
   await submitTransferSearch(page, query)
   const transfers = page.locator('section.card').filter({has:page.getByRole('heading',{name:'Transfers',exact:true})})
   const rows = transfers.locator('tbody tr')
   await expect(rows).toHaveCount(1)
   await expect(rows.first()).toContainText('$2,100.34')
   const result = rows.first().getByRole('link')
   const href = await result.getAttribute('href')
   if (journalHref) assert.equal(href, journalHref)
   journalHref = href
   await result.click()
   await expect(page.getByRole('heading',{name:/^Journal entry /}).first()).toBeVisible()
   await expect(page.locator('tbody tr').filter({hasText:'Reserve savings'}).locator('td[data-label="Debit"]')).toHaveText('$2,100.34')
   await expect(page.locator('tbody tr').filter({hasText:'Operating checking'}).locator('td[data-label="Credit"]')).toHaveText('$2,100.34')
  }
  assert.deepEqual(errors,[])
  await page.close()
 }
 const email = 'limited-accountant@example.test'
 await cmd('member.save', { email, name: 'Limited Accountant', role: 'accountant', bankAccounts: [bank.id] })
 const invite = mail.findLast(message => [message.to].flat().includes(email))
 const token = new URL(invite.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
 const limited = await browser.newContext(); t.after(() => limited.close())
 assert.equal((await limited.request.post(app.origin+'/auth/confirm',{headers:{origin:app.origin},data:{token},maxRedirects:0})).status(),303)
 const limitedState = await (await limited.request.get(app.origin+'/api/pantry/state')).json()
 assert.deepEqual(limitedState.bankAccounts.map(account => account.id), [bank.id])
 const limitedPage = await limited.newPage()
 for (const query of transferQueries) {
  await submitTransferSearch(limitedPage, query)
  await expect(limitedPage.getByRole('heading',{name:'No matching records',exact:true})).toBeVisible()
 }
 await context.close()
}
