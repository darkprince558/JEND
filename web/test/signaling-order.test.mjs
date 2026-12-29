import {test} from 'node:test'
import assert from 'node:assert/strict'
import {JendWebRTC} from '../src/lib/webrtc.ts'
import {makeWordRoom, receiveArgument} from '../src/lib/transferCode.ts'

test('word rooms are accepted by the terminal parser', () => {
  for (let i=0;i<100;i++) {
    const room=makeWordRoom()
    assert.match(room,/^[a-z]{4}-[a-z]{4}-[a-z]{4}$/)
    assert.equal(receiveArgument(room),room)
  }
})

test('combined legacy frames and early candidates wait for the offer', async t => {
  const events=[]
  let socket
  const globals={
    window:{location:{hostname:'localhost'}},
    WebSocket:class {
      static OPEN=1
      readyState=1
      constructor(){socket=this}
      send(data){events.push(JSON.parse(data).type)}
      close(){}
    },
    RTCPeerConnection:class {
      async setRemoteDescription(s){this.remoteDescription=s;events.push('remote')}
      async addIceCandidate(c){assert.ok(this.remoteDescription); events.push(c.candidate)}
      async createAnswer(){return {type:'answer'}}
      async setLocalDescription(){}
      close(){}
    },
    RTCSessionDescription:class {constructor(desc){Object.assign(this,desc)}},
    RTCIceCandidate:class {constructor(ice){Object.assign(this,ice)}}
  }
  for (const [key,value] of Object.entries(globals)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    t.after(()=>{if(old) Object.defineProperty(globalThis,key,old); else delete globalThis[key]})
    Object.defineProperty(globalThis,key,{value, configurable:true})
  }
  const peer=new JendWebRTC()
  peer.onError=msg=>events.push(msg)
  const connecting=peer.connectSignalingServer('aBc345',false)
  socket.onopen()
  await connecting
  socket.onmessage({data:'{"type":"candidate","payload":{"candidate":"early"}}\n{"type":"offer","payload":{"type":"offer"}}'})
  socket.onmessage({data:'{"type":"candidate","payload":{"candidate":"late"}}'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(events,['join','remote','early','answer','late'])
  peer.disconnect()
})
