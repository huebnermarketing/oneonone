/**
 * Remote-call audio for the in-app recorder: the browser shares a tab (Google Meet / Zoom web) or, on
 * Windows, the screen with system audio; its audio track is mixed with the microphone so both sides of a
 * remote one-on-one end up in one recording. Only audio is used — the shared picture is never recorded.
 * Chrome and Edge support tab audio; Firefox and Safari share no audio (we detect that and explain).
 */

export class CallAudioError extends Error {}

/** True when the browser can be asked to share a tab (audio support is only known after the user picks). */
export function canCaptureCallAudio(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia && typeof window !== 'undefined' && 'AudioContext' in window
}

export interface CallCapture {
  /** Audio only */
  stream: MediaStream
  /** Called once if the person stops sharing (Chrome's "Stop sharing" bar) or closes the call tab */
  onEnded(cb: () => void): void
  stop(): void
}

/** Ask the person to share the meeting tab with its audio. Throws CallAudioError with a message to show. */
export async function captureCallAudio(): Promise<CallCapture> {
  let display: MediaStream
  try {
    display = await navigator.mediaDevices.getDisplayMedia({
      // a picture must be requested to get the picker; it is never recorded
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      // Chrome/Edge hints: offer tabs first, hide this tab, allow "share system audio" on Windows
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
      systemAudio: 'include',
      surfaceSwitching: 'include',
    } as DisplayMediaStreamOptions)
  } catch (err) {
    const name = (err as { name?: string })?.name
    if (name === 'NotAllowedError' || name === 'AbortError') {
      throw new CallAudioError('Call audio wasn’t shared. Press Start again and pick the meeting tab, or switch off “Include call audio”.')
    }
    throw new CallAudioError('This browser can’t share call audio. Use Chrome or Edge, or switch off “Include call audio”.')
  }
  const audio = display.getAudioTracks()
  if (audio.length === 0) {
    display.getTracks().forEach((t) => t.stop())
    throw new CallAudioError('No call audio came through. Pick the Google Meet / Zoom tab and keep “Also share tab audio” ticked (Chrome or Edge). On Windows you can share the entire screen with “Share system audio”.')
  }
  // keep the picture track alive (stopping it can end the share in some browsers) but never use it
  display.getVideoTracks().forEach((t) => (t.enabled = false))
  let ended = false
  const listeners: (() => void)[] = []
  audio[0].addEventListener('ended', () => {
    if (ended) return
    ended = true
    listeners.forEach((cb) => cb())
  })
  return {
    stream: new MediaStream(audio),
    onEnded: (cb) => listeners.push(cb),
    stop: () => {
      ended = true
      display.getTracks().forEach((t) => t.stop())
    },
  }
}

export interface Mix {
  stream: MediaStream
  stop(): void
}

/** One audio stream from several (mic + call). A source that ends just goes quiet; the mix keeps running. */
export function mixStreams(streams: MediaStream[]): Mix {
  const ctx = new AudioContext()
  const dest = ctx.createMediaStreamDestination()
  const sources = streams.map((s) => {
    const node = ctx.createMediaStreamSource(s)
    node.connect(dest)
    return node
  })
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return {
    stream: dest.stream,
    stop() {
      sources.forEach((n) => {
        try {
          n.disconnect()
        } catch {}
      })
      ctx.close().catch(() => {})
    },
  }
}
