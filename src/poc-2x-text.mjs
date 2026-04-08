import process from "node:process"

const ESC = "\x1b"
const ST = `${ESC}\\`
const DEFAULT_TEXT = "A"
const CPR = `${ESC}[6n`
const WIDTH_QUERY = `${ESC}]66;w=2; ${ST}`
const SCALE_QUERY = `${ESC}]66;s=2; ${ST}`
const DEFAULT_SCALE = {
  s: 2,
  n: 9,
  d: 14,
  v: 2,
}

function write(value) {
  process.stdout.write(value)
}

function moveTo(row, col = 1) {
  write(`${ESC}[${row};${col}H`)
}

function enterAltScreen() {
  write(`${ESC}[?1049h${ESC}[2J${ESC}[H${ESC}[?25l`)
}

function leaveAltScreen() {
  write(`${ESC}[0m${ESC}[?25h${ESC}[?1049l`)
}

function decodeCodepoint(value) {
  const normalized = value.trim().replace(/^U\+/i, "").replace(/^0x/i, "")
  const codepoint = Number.parseInt(normalized, 16)
  if (!Number.isFinite(codepoint) || codepoint < 0) {
    throw new Error(`Invalid codepoint: ${value}`)
  }
  return String.fromCodePoint(codepoint)
}

function scaledText(text, metadata = DEFAULT_SCALE) {
  const entries = Object.entries(metadata)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${value}`)
    .join(":")

  return `${ESC}]66;${entries};${text}${ST}`
}

async function detectScaledTextSupport(timeoutMs = 400) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return { supported: false, reason: "stdin/stdout are not attached to a TTY" }
  }

  const stdin = process.stdin
  const previousRawMode = stdin.isRaw
  stdin.setEncoding("utf8")
  stdin.resume()
  stdin.setRawMode?.(true)

  return await new Promise((resolve) => {
    let buffer = ""
    let settled = false

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stdin.off("data", onData)
      stdin.setRawMode?.(Boolean(previousRawMode))
      resolve(result)
    }

    const onData = (chunk) => {
      buffer += chunk
      const matches = [...buffer.matchAll(/\x1b\[(\d+);(\d+)R/g)]

      if (matches.length < 3) return

      const positions = matches.slice(0, 3).map((match) => ({
        row: Number(match[1]),
        col: Number(match[2]),
      }))

      const [before, afterWidth, afterScale] = positions
      const widthSupported = Number.isFinite(afterWidth.col) && Number.isFinite(before.col) && afterWidth.col >= before.col + 2
      const scaledSupported =
        widthSupported &&
        Number.isFinite(afterScale.col) &&
        Number.isFinite(afterWidth.col) &&
        afterScale.col >= afterWidth.col + 2

      finish({
        supported: scaledSupported,
        widthSupported,
        positions,
        rawResponse: buffer,
      })
    }

    const timer = setTimeout(() => {
      finish({
        supported: false,
        reason: "timed out waiting for the terminal capability response",
        rawResponse: buffer,
      })
    }, timeoutMs)

    stdin.on("data", onData)
    write(`\r${CPR}${WIDTH_QUERY}${CPR}${SCALE_QUERY}${CPR}`)
  })
}

async function runProbe() {
  const result = await detectScaledTextSupport()
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  process.exit(result.supported ? 0 : 1)
}

async function runDemo(text, { force = false, full = false } = {}) {
  const capability = force ? { supported: true, forced: true } : await detectScaledTextSupport()

  const stdin = process.stdin
  const previousRawMode = stdin.isRaw
  stdin.setEncoding("utf8")
  stdin.resume()
  stdin.setRawMode?.(true)

  const cleanup = () => {
    stdin.off("data", onKeypress)
    stdin.setRawMode?.(Boolean(previousRawMode))
    leaveAltScreen()
  }

  const onKeypress = (chunk) => {
    if (chunk === "q" || chunk === "\r" || chunk === "\u0003") {
      cleanup()
      process.exit(0)
    }
  }

  process.on("SIGINT", () => {
    cleanup()
    process.exit(130)
  })

  const compareColumn = Math.max(text.length + 10, 28)

  enterAltScreen()

  moveTo(1, 1)
  write(
    capability.supported
      ? "Left = normal terminal text, right = OSC 66 scaled text"
      : "Left = normal terminal text, right = plain fallback (no OSC 66 support)",
  )

  moveTo(2, 1)
  write(text)
  moveTo(2, compareColumn)
  write(capability.supported ? scaledText(text, full ? { s: 2 } : DEFAULT_SCALE) : text)

  moveTo(4, 1)
  write("Normal text below")

  moveTo(6, 1)
  write(
    capability.supported
      ? full
        ? "OSC 66 full 2x mode"
        : "OSC 66 subtle mode: ~1.29x using s=2:n=9:d=14:v=2"
      : capability.reason ?? "OSC 66 not supported here; showing plain fallback",
  )

  moveTo(7, 1)
  write("Press q, Enter, or Ctrl+C to exit")

  stdin.on("data", onKeypress)
}

const args = process.argv.slice(2)
const probeOnly = args.includes("--probe")
const force = args.includes("--force")
const full = args.includes("--full")
const codepointIndex = args.indexOf("--codepoint")
const textArg =
  codepointIndex >= 0 && args[codepointIndex + 1]
    ? decodeCodepoint(args[codepointIndex + 1])
    : args.find((arg, index) => !arg.startsWith("--") && index !== codepointIndex + 1) ?? DEFAULT_TEXT

if (probeOnly) {
  runProbe().catch((error) => {
    process.stderr.write(`${String(error instanceof Error ? error.message : error)}\n`)
    process.exit(1)
  })
} else {
  runDemo(textArg, { force, full }).catch((error) => {
    leaveAltScreen()
    process.stderr.write(`${String(error instanceof Error ? error.message : error)}\n`)
    process.exit(1)
  })
}
