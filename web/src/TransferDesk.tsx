import {ShareFile} from './ShareFile'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, Check, Copy, File, FileText, Link, QrCode, Terminal, X } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { JendWebRTC } from './lib/webrtc'
import { makeWebCode, receiveArgument, webCodeFromLink } from './lib/transferCode'
import { receiveOne, saveIncoming, type Incoming } from './lib/incomingTransfer'
import {bundle,chooseFolder} from './lib/bundle'
import './desk.css'

type Phase = 'idle' | 'opening' | 'waiting' | 'moving' | 'received' | 'sent' | 'error'
const bytes = (n:number) => n < 1024 ? n+' B' : n < 1048576 ? (n/1024).toFixed(1)+' KB' : (n/1048576).toFixed(1)+' MB'

function Folder() {
  return <svg aria-hidden="true" viewBox="0 0 112 82" className="parcel" shapeRendering="crispEdges">
    <path fill="#d6cafa" d="M8 68h92v6H8zM19 74h68v3H19z"/>
    <path fill="#261a49" d="M14 16h30v5h6v5h40v4h5v33h-5v6H14v-5H9V21h5z"/>
    <path fill="#a98aff" d="M14 21h26v5h6v5h44v31H14z"/>
    <path fill="#312250" d="M29 10h42v5h6v5h6v30H29z"/>
    <path fill="#fffdf9" d="M33 14h34v11h12v22H33z"/>
    <path fill="#ad8afc" d="M38 21h21v3H38zM38 28h32v3H38z"/>
    <path fill="#261a49" d="M21 35h82v12h-4v11h-4v7h-6v4H14V55h3V44h4z"/>
    <path fill="#7946ef" d="M25 39h73v6h-4v11h-4v7H19v-7h3V45h3z"/>
    <path fill="#aa86ff" d="M25 39h73v4H25z"/>
    <path fill="#fff" d="M57 46h9v9h-4v-3h-4v4h-4v4h-5v-5h4v-4h4z"/>
    <path fill="#7946ef" d="M94 5h4v5h5v4h-5v5h-4v-5h-5v-4h5zM7 4h4v4H7zM2 36h4v4H2z"/>
  </svg>
}
export function TransferDesk({embedded}:{embedded?:'send'|'receive'}) {
  const [sending, setSending] = useState(embedded ? embedded==='send' : location.pathname!=='/receive')
  const [phase, setPhase] = useState<Phase>('idle')
  const [room,setRoom] = useState(() => webCodeFromLink(location.pathname,location.hash.startsWith('#code=')?location.hash.slice(1):location.search))
  const [textMode,setTextMode]=useState(false)
  const [text,setText]=useState('')
  const [file,setFile]=useState<File>()
  const [result,setResult]=useState<Incoming>()
  const [error,setError]=useState('')
  const [progress,setProgress]=useState(0)
  const [drag,setDrag]=useState(false)
  const [copied,setCopied]=useState('')
  const [seconds,setSeconds]=useState(240)
  const [packing,setPacking]=useState(false)
  const [count,setCount]=useState(0)
  const picker=useRef<HTMLInputElement>(null)
  const rtc=useRef<JendWebRTC|null>(null)
  const stop=useRef<()=>void>(()=>{})
  const size=textMode ? new TextEncoder().encode(text).length : file?.size
  const url=location.origin+'/receive#code='+encodeURIComponent(room)
  const busy=phase==='opening'||phase==='waiting'||phase==='moving'
  useEffect(()=>()=>stop.current(),[])
  useEffect(()=>{
    if (!busy) return
    const guard=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true}
    window.addEventListener('beforeunload',guard)
    return ()=>window.removeEventListener('beforeunload',guard)
  },[busy])
  function reset(clear:boolean) {
    stop.current();setPhase('idle');setError('');setResult(undefined);setCopied('');setProgress(0)
    if(clear){setRoom('');setFile(undefined);setText('')}
  }
  async function select(files:FileList|null){
    if(!files?.length||packing)return
    const list=Array.from(files)
    setFile(undefined);setError('');setPacking(true)
    try{setFile(await bundle(list));setCount(list.length)}
    catch(e){setError(e instanceof Error?e.message:'Could not read these files.')}
    finally{setPacking(false)}
  }
  async function copy(value:string,label:string) {
    try{await navigator.clipboard.writeText(value);setCopied(label);setTimeout(()=>setCopied(''),2000)}
    catch{setError('Clipboard unavailable. Select the code and copy it manually.')}
  }
  async function begin() {
    if(busy)return
    const code=sending?makeWebCode():receiveArgument(room)
    if(!code){setError('Enter the six characters exactly as shown, or a three-word web room.');return}
    if(sending&&textMode&&(size ?? 0)>48000){setError('Keep text under 48 KB or send a file.');return}
    reset(false);setRoom(code);setSeconds(240);setPhase('opening')
    let peer:JendWebRTC
    try{peer=new JendWebRTC()}catch{setPhase('error');setError('This browser cannot start WebRTC. Try a recent browser.');return}
    rtc.current=peer
    const active=()=>rtc.current===peer
    const fail=(message:string)=>{if(active()){stop.current();setPhase('error');setError(message)}}
    const expires=Date.now()+240000
    let deadline=setTimeout(()=>fail('Connection timed out. Check your network and try again.'),15000)
    const countdown=setInterval(()=>{
      const left=Math.ceil((expires-Date.now())/1000)
      setSeconds(Math.max(0,left))
      if(left<=0)fail('The room expired. Start a new transfer.')
    },1000)
    stop.current=()=>{
      rtc.current=null;clearInterval(countdown);clearTimeout(deadline)
      peer.onMessageReceived=peer.onDataChannelOpen=peer.onDataChannelClose=peer.onError=undefined
      peer.disconnect()
    }
    const opened=()=>{
      clearInterval(countdown);clearTimeout(deadline)
      deadline=setTimeout(()=>fail('The peer did not confirm receipt. Check the other device before retrying.'),600000)
      setPhase('moving')
    }
    if(sending){
      peer.onError=fail
      peer.onDataChannelClose=()=>fail('Connection closed before receipt. Check the other device.')
      peer.onMessageReceived=data=>{
        if(!active()||typeof data!=='string')return
        try{
          const ack=JSON.parse(data)
          if(ack.type==='received'&&ack.size===size){stop.current();setPhase('sent')}
        }catch{return}
      }
      peer.onDataChannelOpen=async()=>{
        if(!active())return
        opened()
        try{
          if(textMode){peer.sendData(JSON.stringify({type:'text',payload:text}));setProgress(99)}
          else if(file)await peer.sendFile(file,n=>{if(active())setProgress(n)})
        }catch{fail('Sending stopped. Check both devices and try again.')}
      }
    }else{
      peer.onDataChannelOpen=opened
      receiveOne(peer,(_,n)=>setProgress(n),item=>{
        if(active()){stop.current();setResult(item);setPhase('received')}
      },fail,n=>peer.sendData(JSON.stringify({type:'received',size:n})))
    }
    try{
      if(sending)await peer.startAsSender()
      if(!active())return
      await peer.connectSignalingServer(code,sending)
      if(!active())return
      clearTimeout(deadline)
      if(!sending) deadline=setTimeout(()=>fail('No sender found. Check the code and keep the sending tab open.'),30000)
      setPhase(prev=>prev==='opening'?'waiting':prev)
    }catch{fail('Could not open the transfer room. Check your connection and try again.')}
  }
  const idle=phase==='idle'||phase==='error'
  return <main className={'desk'+(embedded?' embedded':'')}>
    {!embedded&&<header><a className="wordmark" href="/">JEND<span>↗</span></a><nav>
      <a href="/qr-help"><QrCode/>QR guide</a><a href="/console"><Terminal/>Console</a>
      <a href="https://github.com/darkprince558/JEND/releases" target="_blank" rel="noreferrer">Get CLI <ArrowUpRight/></a>
    </nav></header>}
    <div className="workspace">
      {!embedded&&<section className="intro">
        <h1>Move files.<br/><em>Keep it simple.</em></h1>
        <p>Send a file or a note straight to another browser. No account needed.</p>
        <a href="/connect"><span>↔</span> Open a two-way chat</a>
        <a href="/nearby" className="near-link"><span>◎</span> Nearby devices</a>
      </section>}
      <section className="transfer" aria-label="Transfer">
        {!embedded&&<div className="switcher">{[true,false].map(send=>
          <button key={String(send)} aria-pressed={sending===send} disabled={busy||phase==='received'} onClick={()=>{
            if(send===sending)return
            reset(false);setSending(send);setRoom('');history.replaceState(null,'',send?'/':'/receive')
          }}>{send?<ArrowUpRight/>:<ArrowDownLeft/>}{send?'Send':'Receive'}</button>)}</div>}
        <div className="panel">
          {idle&&sending&&<>
            <div className="formats">{['File','Text'].map((label,i)=><button key={label} aria-pressed={textMode===!!i} onClick={()=>{setTextMode(!!i);setError('')}}>{i?<FileText/>:<File/>}{label}</button>)}</div>
            {textMode?<textarea aria-label="Text to send" placeholder="Type or paste a note…" value={text} onChange={e=>setText(e.target.value)}/>:
              <><input type="file" multiple hidden ref={picker} onChange={e=>{select(e.target.files);e.target.value=''}}/>
              <button className={'drop'+(drag?' hover':'')} disabled={packing} onClick={()=>picker.current?.click()} onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)} onDrop={e=>{e.preventDefault();setDrag(false);select(e.dataTransfer.files)}}>
                <Folder/><strong>{packing?'Preparing files…':file?file.name:'Drop files here'}</strong>
                <span>{file?bytes(file.size)+(count>1?' · '+count+' files':''):'or browse this device'}</span>
              </button></>}
            {!file&&!textMode&&<button className="plain" disabled={packing} onClick={()=>chooseFolder(select)}>Choose a folder</button>}
            {file&&!textMode&&<button className="plain" onClick={()=>setFile(undefined)}><X/>Remove file</button>}
            <button className="primary" disabled={textMode?!text.trim():!file} onClick={begin}>Create transfer code <ArrowUpRight/></button>
          </>}
          {idle&&!sending&&<form onSubmit={e=>{e.preventDefault();void begin()}}>
            <h2>Enter a transfer code</h2><p>Ask the sender for their browser code. Uppercase and lowercase letters matter.</p>
            <input aria-label="Transfer code" autoCapitalize="off" autoComplete="off" spellCheck={false} placeholder="ABC123" value={room} onChange={e=>{setRoom(e.target.value.trim());setError('')}}/>
            <button className="primary" disabled={!room}>Join transfer <ArrowDownLeft/></button>
          </form>}
          <div role="status">
            {phase==='opening'&&<h2>Opening room…</h2>}
            {phase==='waiting'&&(sending?<><h2>Share this code</h2><p>On the other device, choose Receive or scan the QR code.</p>
            <div className="pair"><QRCodeSVG value={url} size={112}/><div><strong>{room}</strong><small>Expires in {Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</small></div></div>
            <div className="formats">{['Code','Link'].map((label,i)=><button key={label} onClick={()=>copy(i?url:room,label)}>{copied===label?<><Check/>Copied</>:<>{i?<Link/>:<Copy/>}Copy {label.toLowerCase()}</>}</button>)}</div></>:<><h2>Looking for the sender…</h2><p>Keep both tabs open.</p></>)}
            {phase==='moving'&&<><h2>{progress===99&&sending?'Confirming receipt…':(sending?'Sending':'Receiving')+' · '+progress+'%'}</h2><progress value={progress} max={100}/></>}
            {phase==='received'&&result&&<><h2>Ready to save</h2><p>{result.name} · {bytes(result.blob.size)}</p><button className="primary" onClick={()=>saveIncoming(result)}>Save file <ArrowDownLeft/></button><ShareFile {...result}/></>}
            {phase==='sent'&&<><h2>Received in the other browser</h2><p>The recipient can now save a copy to their device.</p></>}
          </div>
          {!idle&&<button className="plain" onClick={()=>reset(!busy)}>{busy?'Cancel transfer':sending?'Send another':'Done'}</button>}
          {error&&<p role="alert">{error}</p>}
        </div>
        <footer>{busy?'Keep this tab open. Share the code privately.':sending?'Single file up to 512 MiB · ZIP batches up to 128 MiB':'Save only files you expect.'}</footer>
      </section>
    </div>
  </main>
}
