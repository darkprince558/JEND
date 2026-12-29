import type { JendWebRTC } from './webrtc';

export type Incoming = { name: string, blob: Blob };

// Web senders stream immediately after joining. Buffer one complete item in
// memory. Only the recipient's separate Save action may trigger a download.
export function receiveOne(rtc: Pick<JendWebRTC, 'onMessageReceived' | 'onDataChannelClose' | 'onError' | 'disconnect'>,
  progress: (name: string, percent: number) => void,
  ready: (item: Incoming) => void,
  failed: (message: string) => void,
  acknowledge?: (bytes: number) => void) {
  let meta: {name: string, size: number, totalChunks: number} | undefined;
  let chunks: ArrayBuffer[] = [];
  let received = 0;
  let ended = false;
  const stop = () => {
    ended = true;
    chunks = [];
    rtc.onMessageReceived = rtc.onDataChannelClose = rtc.onError = undefined;
    rtc.disconnect();
  };
  const fail = (reason: string) => {
    if (ended) return;
    stop();
    failed(reason);
  };
  const finish = (item: Incoming) => {
    acknowledge?.(item.blob.size);
    stop();
    ready(item);
  };
  rtc.onError = fail;
  rtc.onDataChannelClose = () => fail('Peer disconnected before the transfer finished.');
  rtc.onMessageReceived = data => {
    if (ended) return;
    try {
      if (typeof data === 'string') {
        const m = JSON.parse(data);
        // Older native web senders precede text with an unused file header.
        if (m.type === 'text' && typeof m.payload === 'string' && !received) {
          return finish({name: 'jend-text.txt', blob: new Blob([m.payload], {type: 'text/plain'})});
        }
        if (meta || m.type !== 'file-meta' || typeof m.name !== 'string' || !m.name ||
            /[\\/]/.test(m.name) || Array.from(String(m.name)).some(c => c.charCodeAt(0) < 32) || m.size > 512 * 1024 * 1024 || !Number.isSafeInteger(m.size) || m.size < 0 ||
            m.totalChunks !== Math.ceil(m.size / 16384)) return fail('Invalid file details.');
        meta = m;
      } else {
        if (!meta || !(data instanceof ArrayBuffer) || data.byteLength !== Math.min(16384, meta.size - received)) {
          return fail('Unexpected file data.');
        }
        chunks.push(data);
        received += data.byteLength;
      }
      if (!meta) return;
      if (received === meta.size) return finish({name: meta.name, blob: new Blob(chunks)});
      progress(meta.name, Math.floor(100 * received / meta.size));
    } catch {
      fail('Could not read this transfer.');
    }
  };
  return stop;
}

export function saveIncoming(item: Incoming) {
  const url = URL.createObjectURL(item.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = item.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
