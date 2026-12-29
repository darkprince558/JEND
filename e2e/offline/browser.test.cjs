// Requires a running web build and JEND signaler. No file leaves the two
// browser contexts, except via the configured TURN relay when testing relay.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const {readFile} = require('node:fs/promises')
const base = process.env.JEND_TEST_URL
test('browser transfer over the actual signaler', {skip:!base, timeout:115000}, async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined})
 t.after(()=>browser.close())
 const a=await browser.newPage({viewport:{width:1280,height:800}})
 const b=await browser.newPage({viewport:{width:390,height:844},hasTouch:true})
 const errors=[]
 for(const p of [a,b]){
  p.setDefaultTimeout(16000)
  p.on('pageerror',e=>errors.push(e.message))
  await p.addInitScript(()=>{
   const RTC=window.RTCPeerConnection
   window.RTCPeerConnection=class extends RTC {
    constructor(...args){
     super(...args)
     this.addEventListener('connectionstatechange',async()=>{
      if(this.connectionState!=='connected')return
      const stats=await this.getStats()
      stats.forEach(r=>{
       if(r.type==='transport'&&r.selectedCandidatePairId){
        const pair=stats.get(r.selectedCandidatePairId)
        window.route=[stats.get(pair.localCandidateId).candidateType,stats.get(pair.remoteCandidateId).candidateType]
       }
      })
     })
    }
   }
  })
 }
 for(const [name,buffer,text] of [['東京 é.txt',Buffer.alloc(4194321,51)],['empty.bin',Buffer.alloc(0)],['jend-text.txt',Buffer.from('Quick note 👋'),true]]){
  await a.goto(base)
  if(text){
   await a.getByRole('button',{name:'Text',exact:true}).click()
   await a.getByRole('textbox').fill(buffer.toString())
  }else await a.locator('input[type=file]').setInputFiles({name,buffer,mimeType:'application/octet-stream'})
  await a.getByRole('button',{name:/create transfer/i}).click()
  const code=await a.locator('.pair strong').innerText()
  await b.goto(base+'/receive?code='+code)
  assert.equal(await b.getByRole('textbox').inputValue(),code)
  await b.getByRole('button',{name:'Join transfer'}).click()
  const button=b.getByRole('button',{name:'Save file'})
  await button.waitFor()
  await a.getByText('Received in the other browser').waitFor()
  const [download]=await Promise.all([b.waitForEvent('download'),button.click()])
  assert.equal(download.suggestedFilename(),name)
  assert.deepEqual(await readFile(await download.path()),buffer)
  assert.ok(await b.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const route=await b.evaluate(()=>window.route)
  if(process.env.JEND_EXPECT_RELAY)assert.ok(route?.includes('relay'))
  console.log('Verified',buffer.length,'bytes',route)
 }
 await b.goto(base)
 await b.getByRole('button',{name:'Receive',exact:true}).click()
 await b.getByRole('textbox').fill('123')
 await b.getByRole('button',{name:'Join transfer'}).click()
 await b.getByRole('alert').waitFor()
 assert.deepEqual(errors,[])
})
