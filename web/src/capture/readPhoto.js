// Classic worker. Each scan gets its own filesystem and WASM memory, discarded
// on cancellation or completion. All URLs are build assets supplied by Extract.
self.onmessage = async ({ data }) => {
  try {
    if (data.qr) {
      self.importScripts(data.qr)
      const { width, height, data: pixels } = data.image
      const code = self.jsQR(pixels, width, height, { inversionAttempts: 'attemptBoth' })
      self.postMessage({ text: code?.data ?? '' })
      return
    }
    self.importScripts(data.engine)
    const core = await self.TesseractCore({
      locateFile: () => data.wasm,
      TesseractProgress: (percent) => self.postMessage({ percent }),
    })
    core.FS.writeFile('/eng.traineddata', data.model)
    core.FS.writeFile('/input', new Uint8Array(await data.image.arrayBuffer()))
    const api = new core.TessBaseAPI()
    if (api.Init(null, 'eng', 1) !== 0 || api.SetImageFile(1, 0) !== 0) {
      throw Error('Cannot open image.')
    }
    const text = api.GetUTF8Text().trim()
    api.End()
    self.postMessage({ text })
  } catch {
    self.postMessage({ failed: true })
  }
}
