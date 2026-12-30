// Inject into a browser page. Canvas produces a real MediaStreamTrack.
// Only the capture source is synthetic. The app must own and stop each track.
module.exports = function cameraFixture() {
  // A known two-tone scene lets us detect blank or mirrored captures
  // through the actual video, JPEG, WebRTC and clipboard pipeline.
  window.cameraCount = 0
  MediaDevices.prototype.getUserMedia = async function ({ video, audio }) {
    window.cameraCount++
    if (!video || audio) throw Error('Expected a camera-only request')
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 480
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(15)
    const [track] = stream.getVideoTracks()
    function draw() {
      if (track.readyState === 'ended') return
      ctx.fillStyle = 'red'
      ctx.fillRect(0, 0, 320, 480)
      ctx.fillStyle = 'blue'
      ctx.fillRect(320, 0, 320, 480)
      requestAnimationFrame(draw)
    }
    draw()
    return stream
  }
}
