import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import process from "node:process"
import { spawnSync } from "node:child_process"

const ESC = "\x1b"
const ST = `${ESC}\\`
const DEFAULT_TEXT = "A"
const DEFAULT_ROWS = 2
const DEFAULT_FONT_FAMILY = process.env.TUI_FONT_FAMILY || ""
const CHUNK_SIZE = 4096
const PIXEL_QUERY = `${ESC}[14t`
const DEFAULT_SCALE_MULTIPLIER = 4.0
const FALLBACK_LABEL = "plain fallback"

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

function encodeKittyGraphics(pngBytes, rows) {
  const payload = pngBytes.toString("base64")
  let firstChunk = true

  for (let index = 0; index < payload.length; index += CHUNK_SIZE) {
    const chunk = payload.slice(index, index + CHUNK_SIZE)
    const hasMore = index + CHUNK_SIZE < payload.length ? 1 : 0
    const metadata = firstChunk ? `a=T,f=100,r=${rows},C=1,m=${hasMore}` : `m=${hasMore}`
    write(`${ESC}_G${metadata};${chunk}${ST}`)
    firstChunk = false
  }
}

function likelySupportsKittyGraphics() {
  return (
    process.env.TERM_PROGRAM === "ghostty" ||
    typeof process.env.KITTY_WINDOW_ID === "string" ||
    typeof process.env.GHOSTTY_RESOURCES_DIR === "string" ||
    process.env.TERM === "xterm-kitty"
  )
}

function cleanupAndExit(code, cleanup) {
  cleanup()
  process.exit(code)
}

function decodeCodepoint(value) {
  const normalized = value.trim().replace(/^U\+/i, "").replace(/^0x/i, "")
  const codepoint = Number.parseInt(normalized, 16)
  if (!Number.isFinite(codepoint) || codepoint < 0) {
    throw new Error(`Invalid codepoint: ${value}`)
  }
  return String.fromCodePoint(codepoint)
}

async function queryTerminalPixels(stdin, stdout, timeoutMs = 250) {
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
      const match = buffer.match(/\x1b\[4;(\d+);(\d+)t/)
      if (!match) return

      finish({
        pixelHeight: Number(match[1]),
        pixelWidth: Number(match[2]),
      })
    }

    const timer = setTimeout(() => {
      finish(null)
    }, timeoutMs)

    stdin.on("data", onData)
    stdout.write(PIXEL_QUERY)
  })
}

function parseArgs(argv) {
  const parsed = {
    once: false,
    text: DEFAULT_TEXT,
    fontFamily: DEFAULT_FONT_FAMILY,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--once") {
      parsed.once = true
      continue
    }
    if (arg === "--font") {
      index += 1
      parsed.fontFamily = argv[index] ?? parsed.fontFamily
      continue
    }
    if (arg === "--codepoint") {
      index += 1
      if (argv[index]) {
        parsed.text = decodeCodepoint(argv[index])
      }
      continue
    }
    if (!arg.startsWith("--") && parsed.text === DEFAULT_TEXT) {
      parsed.text = arg
    }
  }

  return parsed
}

function renderNativeTextPng(text, fontFamily, metrics) {
  const scriptPath = path.join(process.cwd(), "src", "render_native_text.swift")
  const tempDir = mkdtempSync(path.join(tmpdir(), "tui-font-"))
  const outputPath = path.join(tempDir, "text.png")
  const args = [
    scriptPath,
    "--text",
    text,
    "--output",
    outputPath,
    "--canvas-height",
    String(metrics.bandHeightPx),
    "--target-glyph-height",
    String(metrics.targetGlyphHeightPx),
    "--padding-x",
    String(metrics.paddingXPx),
  ]

  if (fontFamily) {
    args.push("--font-family", fontFamily)
  }

  const result = spawnSync("swift", args, {
    encoding: "utf8",
    env: process.env,
  })

  if (result.status !== 0) {
    rmSync(tempDir, { recursive: true, force: true })
    const reason = result.stderr?.trim() || result.stdout?.trim() || "swift text rendering failed"
    throw new Error(reason)
  }

  const png = readFileSync(outputPath)
  rmSync(tempDir, { recursive: true, force: true })
  return png
}

function resolveMetrics(pixelSize, stdout, rows) {
  const fallbackCellHeight = 20
  const fallbackCellWidth = 10
  const cellHeightPx =
    pixelSize && stdout.rows ? Math.max(1, Math.round(pixelSize.pixelHeight / stdout.rows)) : fallbackCellHeight
  const cellWidthPx =
    pixelSize && stdout.columns ? Math.max(1, Math.round(pixelSize.pixelWidth / stdout.columns)) : fallbackCellWidth

  return {
    cellHeightPx,
    cellWidthPx,
    bandHeightPx: Math.max(rows * cellHeightPx, cellHeightPx + 1),
    targetGlyphHeightPx: Math.max(1, Math.round(cellHeightPx * DEFAULT_SCALE_MULTIPLIER)),
    paddingXPx: Math.max(2, Math.round(cellWidthPx * 0.2)),
  }
}

async function runDemo(text, rows, waitForExit, fontFamily) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("This demo needs to run in an interactive terminal.")
  }

  const stdin = process.stdin
  const stdout = process.stdout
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
      cleanupAndExit(chunk === "\u0003" ? 130 : 0, cleanup)
    }
  }

  process.on("SIGINT", () => cleanupAndExit(130, cleanup))

  const compareColumn = Math.max(text.length + 10, 28)
  const graphicsSupported = likelySupportsKittyGraphics()
  let metrics = null
  let pngBytes = null

  if (graphicsSupported) {
    const pixelSize = await queryTerminalPixels(stdin, stdout)
    stdin.setRawMode?.(true)
    metrics = resolveMetrics(pixelSize, stdout, rows)
    pngBytes = renderNativeTextPng(text, fontFamily, metrics)
  }

  enterAltScreen()
  moveTo(1, 1)
  write(graphicsSupported
    ? `Left = normal terminal text, right = rendered text${fontFamily ? `  font=${fontFamily}` : ""}  target=${metrics.targetGlyphHeightPx}px`
    : `Left = normal terminal text, right = ${FALLBACK_LABEL}${fontFamily ? `  font=${fontFamily}` : ""}`)
  moveTo(2, 1)
  write(text)
  moveTo(2, compareColumn)
  if (graphicsSupported) {
    encodeKittyGraphics(pngBytes, rows)
  } else {
    write(text)
  }
  moveTo(rows + 2, 1)
  write("Normal text below")
  moveTo(rows + 4, 1)
  write(waitForExit ? "Press q, Enter, or Ctrl+C to exit" : "Rendered once in Kitty graphics mode")

  if (!waitForExit) {
    cleanupAndExit(0, cleanup)
    return
  }

  stdin.on("data", onKeypress)
}

const args = parseArgs(process.argv.slice(2))

runDemo(args.text, DEFAULT_ROWS, !args.once, args.fontFamily).catch((error) => {
  leaveAltScreen()
  process.stderr.write(`${String(error instanceof Error ? error.message : error)}\n`)
  process.exit(1)
})
