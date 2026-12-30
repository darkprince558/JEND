import server from '../api/ws.js'
server.listen(8789, '127.0.0.1', () =>
  console.log('JEND Tunnel signaling on ws://127.0.0.1:8789/api/ws'),
)
