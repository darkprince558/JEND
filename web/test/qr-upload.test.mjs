import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { setImmediate as tick } from 'node:timers/promises'

// Run the actual QR page's inline code and button handlers, without loading
// external scripts, connecting to AWS or opening a network socket.
const html = readFileSync(new URL('../public/qr/upload.html', import.meta.url), 'utf8')
const script = new vm.Script(html.split('<script>')[1].split('</script>')[0])

function page(open = true) {
    const elements = {}
    for (const [, id, attrs] of html.matchAll(/id="([^"]+)"([^>]*)>/g)) {
        elements[id] = {
            style: {}, hidden: attrs.includes('hidden'), appendChild() {},
            addEventListener(type, handler) { this[type] = handler },
            click() { vm.runInContext(attrs.match(/onclick="([^"]+)"/)[1], context) }
        }
    }
    const timers = new Set()
    const sent = []
    const dc = {
        readyState: open ? 'open' : 'connecting', bufferedAmount: 0,
        send(data) { sent.push(data) },
        ack() { this.onmessage({data: 'file-ok'}) }
    }
    const pc = {
        createDataChannel(label) { assert.equal(label, 'jend-upload'); return dc },
        async createOffer() { return {type: 'offer', sdp: 'offer'} },
        async setLocalDescription(offer) { this.localDescription = offer },
        close() { dc.readyState = 'closed' }
    }
    const context = vm.createContext({
        window: {location: {hash: ''}},
        document: {getElementById: id => elements[id], createElement: () => ({})},
        RTCPeerConnection: function () { return pc },
        setTimeout(fn) { timers.add(fn); return fn },
        clearTimeout(fn) { timers.delete(fn) }
    })
    script.runInContext(context)
    context.initWebRTC()
    if (open) dc.onopen()
    function start(...files) {
        elements.fileInput.change({target: {files}})
        elements.uploadBtn.click()
    }
    return {context, pc, dc, sent, timers, start, ui: elements}
}

test('files are separate, byte-exact, ordered and acknowledged, including empty files', async () => {
    const {dc, sent, start, ui, timers} = page()
    const bytes = new Uint8Array(16387).fill(42)
    start(new File([bytes], 'one'), new File([], 'empty'), new File(['123'], 'three'))
    dc.ack() // premature ACK while a read is in flight
    await tick()
    assert.deepEqual(JSON.parse(sent[0]), {type: 'file-meta', name: 'one', size: bytes.length})
    assert.deepEqual(sent.slice(1), [bytes.slice(0, 16384).buffer, bytes.slice(16384).buffer, 'EOF'])
    assert.equal(ui.progressFill.style.width, '99%')
    dc.ack()
    assert.deepEqual(JSON.parse(sent[4]), {type: 'file-meta', name: 'empty', size: 0})
    assert.equal(sent[5], 'EOF')
    assert.equal(ui.progressFill.style.width, '99%')
    dc.ack()
    await tick()
    assert.equal(JSON.parse(sent[6]).name, 'three')
    assert.equal(new TextDecoder().decode(sent[7]), '123')
    assert.equal(sent[8], 'EOF')
    assert.equal(ui.progressFill.style.width, '99%')
    dc.ack()
    dc.ack()
    assert.deepEqual(sent.slice(9), ['done'])
    assert.equal(ui.progressFill.style.width, '100%')
    assert.equal(timers.size, 0)
    ui.moreBtn.click()
    start(new File([], 'a'), new File([], 'b'))
    assert.equal(ui.progressFill.style.width, '0%')
    dc.ack()
    assert.equal(ui.progressFill.style.width, '50%')
    dc.ack()
    assert.equal(ui.statusText.textContent, 'Done')
})

test('backpressure stops reads, pause/resume preserves offset and cancel ignores late events', async () => {
    const {dc, sent, start, ui, timers} = page()
    const reads = []
    start({name: 'large', size: 5 * 2 ** 30, slice(a, b) {
        reads.push([a, b])
        dc.bufferedAmount = 1024 * 1024
        return new Blob([new Uint8Array(b - a)])
    }})
    await tick()
    assert.deepEqual(reads, [[0, 16384]])
    assert.equal(timers.size, 1)
    ui.pauseBtn.click()
    dc.bufferedAmount = 0
    dc.onbufferedamountlow()
    assert.equal(reads.length, 1)
    ui.pauseBtn.click()
    assert.deepEqual(reads[1], [16384, 32768])
    ui.cancelBtn.click()
    await tick()
    dc.onbufferedamountlow()
    dc.ack()
    assert.equal(sent.length, 2)
    assert.equal(dc.readyState, 'closed')
    assert.equal(timers.size, 0)
})

test('rejection, close, timeout and read/send failures cannot advance the queue', async () => {
    for (const failure of ['reject', 'close', 'timeout', 'read', 'send']) {
        const {dc, sent, start, ui, timers} = page()
        const file = new File(['data'], 'one')
        if (failure === 'read') file.slice = () => new Blob([])
        if (failure === 'send') dc.send = () => { throw new Error('buffer full') }
        start(file, new File([], 'two'))
        if (failure === 'reject') dc.onmessage({data: 'file-error:Rejected by user'})
        if (failure === 'close') dc.onclose()
        await tick()
        if (failure === 'timeout') [...timers][0]()
        dc.ack()
        assert.equal(sent.length, {reject: 1, close: 1, timeout: 3, read: 1, send: 0}[failure])
        assert.equal(dc.readyState, 'closed')
        assert.equal(timers.size, 0)
        assert.match(ui.progressText.textContent, /0\/2 confirmed/)
    }
})

test('early browser and CLI candidates survive a delayed answer, with session isolation', async () => {
    const {context, pc} = page(false)
    const published = []
    const added = []
    context.Paho = {Message: function (payload) { this.payloadString = payload }}
    context.mqttClient = {
        isConnected: () => true,
        send(msg) { published.push(JSON.parse(msg.payloadString).type) }
    }
    const sessionId = context.sessionId
    const signal = candidate => context.handleSignalingMessage({type: 'ice-server', candidate, sessionId})
    let finish
    pc.setRemoteDescription = () => new Promise(resolve => { finish = resolve })
    pc.addIceCandidate = async candidate => {
        if (candidate.candidate === 'bad') throw new Error('unusable')
        added.push(candidate.candidate)
    }
    pc.onicecandidate({candidate: {candidate: 'browser.local'}})
    await context.handleSignalingMessage({type: 'ice-server', sessionId: 'other', candidate: 'ignore'})
    await signal('bad')
    await signal('candidate:1 1 UDP 1 100.86.7.8 9001 typ host')
    const answer = context.handleSignalingMessage({type: 'answer', sessionId, sdp: 'answer'})
    await signal('candidate:2 1 UDP 1 fd7a:115c:a1e0::1 9002 typ host')
    assert.deepEqual(added, [])
    assert.deepEqual(published, ['offer'])
    finish()
    await answer
    await signal('later')
    assert.deepEqual(published, ['offer', 'ice'])
    assert.deepEqual(added, ['candidate:1 1 UDP 1 100.86.7.8 9001 typ host',
        'candidate:2 1 UDP 1 fd7a:115c:a1e0::1 9002 typ host', 'later'])
})

test('only the selected pair determines route, with no LAN or VPN inference', async () => {
    const {context, pc, ui} = page()
    const stats = new Map([
        ['transport', {type: 'transport', selectedCandidatePairId: 'active'}],
        ['unused', {type: 'candidate-pair', state: 'succeeded', localCandidateId: 'turn', remoteCandidateId: 'peer'}],
        ['active', {type: 'candidate-pair', state: 'succeeded', localCandidateId: 'local', remoteCandidateId: 'peer'}],
        ['turn', {candidateType: 'relay'}],
        ['local', {candidateType: 'host', address: '192.168.1.2'}],
        ['peer', {candidateType: 'host', address: '192.168.1.3'}]
    ])
    pc.getStats = async () => stats
    for (const [type, label] of [['host', 'Direct ICE (host pair)'], ['srflx', 'Direct ICE'],
        ['prflx', 'Direct ICE'], ['relay', 'TURN relay'], [undefined, 'Path unknown']]) {
        stats.get('peer').candidateType = type
        await context.showRoute()
        assert.equal(ui.route.textContent, label)
    }
    stats.get('transport').selectedCandidatePairId = 'unused'
    await context.showRoute()
    assert.equal(ui.route.textContent, 'TURN relay')
    stats.delete('transport')
    await context.showRoute()
    assert.equal(ui.route.textContent, 'Path unknown')
})

test('failed and stalled ICE give a manual local fallback without replaying files', () => {
    for (const timeout of [true, false]) {
        const {pc, dc, ui, timers, sent} = page(false)
        assert.equal(ui.fallback.hidden, true)
        if (timeout) [...timers][0]()
        else {
            pc.iceConnectionState = 'failed'
            pc.oniceconnectionstatechange()
        }
        assert.equal(ui.fallback.hidden, false)
        assert.equal(dc.readyState, 'closed')
        assert.equal(timers.size, 0)
        assert.deepEqual(sent, [])
    }
})
