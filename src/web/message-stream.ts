import type { ServerResponse } from 'node:http'

const REFRESH_MS = 1_500
const HEARTBEAT_TICKS = 10

export function streamConversation<T>(
  res: ServerResponse,
  readLatest: () => T[],
  onError: (error: unknown) => void,
): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  })
  let latest: string | undefined
  let idleTicks = 0
  let blockedTicks = 0
  const send = () => {
    try {
      if (res.writableNeedDrain) {
        if (++blockedTicks >= HEARTBEAT_TICKS) res.destroy()
        return
      }
      blockedTicks = 0
      const current = JSON.stringify(readLatest())
      if (current === latest && ++idleTicks < HEARTBEAT_TICKS) return
      const frame = current === latest ? ': heartbeat\n\n' : `data: ${current}\n\n`
      latest = current
      idleTicks = 0
      // Reconnecting gets a fresh snapshot. A slow reader must not queue
      // repeated copies of the conversation in the server's write buffer.
      res.write(frame)
    } catch (error) {
      onError(error)
      res.end()
    }
  }
  const timer = setInterval(send, REFRESH_MS)
  timer.unref()
  res.once('close', () => clearInterval(timer))
  res.once('finish', () => clearInterval(timer))
  send()
}
