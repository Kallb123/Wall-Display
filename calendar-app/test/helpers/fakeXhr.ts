// A stand-in for XMLHttpRequest, for the share sheet's upload (app/utils/shareUpload.ts):
// it records what was sent and lets the test play the server's side, one step at a time.

export interface SentUpload {
  method: string
  url: string
  headers: Record<string, string>
  body: FormData
}

export class FakeXhr {
  static all: FakeXhr[] = []
  /** Decides how each upload ends, in the page's own order; left alone, an upload hangs until the test answers it. */
  static onSend: ((xhr: FakeXhr) => void) | null = null

  method = ''
  url = ''
  headers: Record<string, string> = {}
  body: FormData | null = null
  aborted = false
  status = 0
  responseText = ''
  responseType = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeout: (() => void) | null = null
  onabort: (() => void) | null = null
  upload: { onprogress: ((event: { lengthComputable: boolean, loaded: number, total: number }) => void) | null, onload: (() => void) | null } = { onprogress: null, onload: null }

  constructor() {
    FakeXhr.all.push(this)
  }

  open(method: string, url: string) {
    this.method = method
    this.url = url
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }

  send(body: FormData) {
    this.body = body
    FakeXhr.onSend?.(this)
  }

  abort() {
    this.aborted = true
    this.onabort?.()
  }

  // The test's side.
  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total })
  }

  bytesSent() {
    this.upload.onload?.()
  }

  answer(status: number, json: unknown) {
    this.status = status
    this.responseText = JSON.stringify(json)
    this.onload?.()
  }

  fail() {
    this.onerror?.()
  }

  get sent(): SentUpload {
    return { method: this.method, url: this.url, headers: this.headers, body: this.body! }
  }
}
