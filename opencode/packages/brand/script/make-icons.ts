// Makes every icon the app ships from the drawings in ../src/inko.ts. Run with `bun run icons` in this package.
// No image library: the drawings are pixel art, so each size is written as exact pixels, scaled by whole numbers only.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { deflateSync } from "node:zlib"
import { type Art, artSvg, faceArt, markPath, smallArt, tinyArt } from "../src/inko.ts"

const packages = path.resolve(import.meta.dir, "../..")
const ART = path.join(packages, "brand/art")
const DEEP_SEA = [15, 34, 56] as const
/** A dev build gets an orange corner, a beta build a violet one, so a test version is never taken for the real one. */
const CORNER = { prod: undefined, beta: [155, 123, 255], dev: [255, 140, 40] } as const
type Channel = keyof typeof CORNER
type Color = readonly number[]

type Image = { size: number; height: number; rgba: Uint8Array }

function blank(size: number, height = size): Image {
  return { size, height, rgba: new Uint8Array(size * height * 4) }
}

function put(image: Image, x: number, y: number, color: Color, alpha = 255) {
  if (x < 0 || y < 0 || x >= image.size || y >= image.height) return
  image.rgba.set([color[0]!, color[1]!, color[2]!, alpha], (y * image.size + x) * 4)
}

/** A deep-sea square with round corners, anti-aliased by sampling each edge pixel 4 x 4 times. */
function background(size: number, radius = size * 0.22) {
  const image = blank(size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = 0
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const px = x + (sx + 0.5) / 4
          const py = y + (sy + 0.5) / 4
          const dx = Math.max(radius - px, 0, px - (size - radius))
          const dy = Math.max(radius - py, 0, py - (size - radius))
          if (dx * dx + dy * dy <= radius * radius) inside++
        }
      }
      if (inside) put(image, x, y, DEEP_SEA, Math.round((inside / 16) * 255))
    }
  }
  return image
}

function draw(image: Image, art: Art, scale: number) {
  const left = Math.floor((image.size - art.width * scale) / 2)
  const top = Math.floor((image.height - art.height * scale) / 2)
  art.colors.forEach((hex, index) => {
    if (!hex) return
    const color = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
    const x = left + (index % art.width) * scale
    const y = top + Math.floor(index / art.width) * scale
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) put(image, x + dx, y + dy, color)
  })
}

/** The icon at one size. 16 to 24 px use the tiny drawing with no square behind it, so it stays as large as it can. */
export function icon(size: number, channel: Channel = "prod"): Image {
  const image = (() => {
    if (size <= 24) {
      const out = blank(size)
      draw(out, tinyArt(size), 1)
      return out
    }
    const out = background(size)
    if (size < 40) draw(out, smallArt(size), 1)
    else if (size < 56) draw(out, smallArt(40), 1)
    else if (size < 70) draw(out, smallArt(Math.min(size - 8, 48)), 1)
    else draw(out, faceArt(), Math.max(1, Math.floor((size * (size < 140 ? 0.97 : 0.9)) / 61)))
    return out
  })()
  const corner = CORNER[channel]
  if (corner) {
    const side = Math.max(5, Math.round(size * 0.34))
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side - y; x++) put(image, size - 1 - x, size - 1 - y, corner)
  }
  return image
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function chunk(type: string, data: Uint8Array) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, "ascii")
  out.set(data, 8)
  let crc = 0xffffffff
  for (const byte of out.subarray(4, 8 + data.length)) crc = CRC[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length)
  return out
}

export function png(image: Image) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(image.size, 0)
  header.writeUInt32BE(image.height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  const raw = Buffer.alloc((image.size * 4 + 1) * image.height)
  for (let y = 0; y < image.height; y++)
    raw.set(image.rgba.subarray(y * image.size * 4, (y + 1) * image.size * 4), y * (image.size * 4 + 1) + 1)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array()),
  ])
}

export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256] as const

export function ico(channel: Channel = "prod", sizes: readonly number[] = ICO_SIZES) {
  const images = sizes.map((size) => png(icon(size, channel)))
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i
    header.set([size % 256, size % 256, 0, 0], at)
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(images[i]!.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += images[i]!.length
  })
  return Buffer.concat([header, ...images])
}

function icns(channel: Channel) {
  const entries = (
    [
      ["icp4", 16],
      ["icp5", 32],
      ["icp6", 64],
      ["ic07", 128],
      ["ic08", 256],
      ["ic09", 512],
      ["ic10", 1024],
      ["ic11", 32],
      ["ic12", 64],
      ["ic13", 256],
      ["ic14", 512],
    ] as const
  ).map(([type, size]) => {
    const data = png(icon(size, channel))
    const head = Buffer.alloc(8)
    head.write(type, 0, "ascii")
    head.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([head, data])
  })
  const head = Buffer.alloc(8)
  head.write("icns", 0, "ascii")
  head.writeUInt32BE(8 + entries.reduce((sum, entry) => sum + entry.length, 0), 4)
  return Buffer.concat([head, ...entries])
}

/** Replaces each PNG below `dir` with Inko at the size the old picture had. */
function replacePngs(dir: string, channel: Channel) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) replacePngs(file, channel)
    else if (entry.name.endsWith(".png")) {
      const old = readFileSync(file)
      const width = old.readUInt32BE(16)
      if (width !== old.readUInt32BE(20)) continue
      writeFileSync(file, png(icon(width, channel)))
    }
  }
}

/** Git stores some of these as links into packages/ui. On Windows they are checked out as a text file with the path. */
const isLink = (file: string) => !statSync(file).isFile() || readFileSync(file).subarray(0, 3).toString() === "../"

/** The picture shown when a link to the app is shared: Inko above the name, on the deep sea. */
function share() {
  const image = blank(1200, 630)
  for (let y = 0; y < 630; y++) for (let x = 0; x < 1200; x++) put(image, x, y, DEEP_SEA)
  draw(image, faceArt(), 8)
  return png(image)
}

function write(file: string, data: string | Uint8Array) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
}

if (import.meta.main) {
  write(path.join(ART, "inko-happy.svg"), artSvg(faceArt("happy")))
  write(path.join(ART, "inko-working.svg"), artSvg(faceArt("working")))
  write(path.join(ART, "inko-sleeping.svg"), artSvg(faceArt("sleeping")))
  write(path.join(ART, "inko-worried.svg"), artSvg(faceArt("worried")))
  write(path.join(ART, "inko-small.svg"), artSvg(smallArt(32)))
  write(path.join(ART, "inko-tiny.svg"), artSvg(tinyArt(16)))
  write(
    path.join(ART, "inko-mark.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" shape-rendering="crispEdges"><path fill="currentColor" d="${markPath()}"/></svg>\n`,
  )
  write(path.join(ART, "inko-512.png"), png(icon(512)))
  // The contact sheet: every icon size side by side on a light and on a dark strip, for checking by eye.
  write(path.join(ART, "preview.png"), png(sheet()))

  for (const channel of ["prod", "beta", "dev"] as const) {
    const dir = path.join(packages, "desktop/icons", channel)
    replacePngs(dir, channel)
    write(path.join(dir, "icon.ico"), ico(channel))
    write(path.join(dir, "icon.icns"), icns(channel))
  }

  for (const dir of [path.join(packages, "app/public"), path.join(packages, "ui/src/assets/favicon")]) {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name)
      if (isLink(file)) continue
      if (/^favicon(-v3)?\.ico$/.test(name)) write(file, ico("prod", [16, 32, 48]))
      else if (/^favicon(-v3)?\.svg$/.test(name)) write(file, artSvg(tinyArt(16)))
      else if (/^(apple-touch-icon|favicon-96x96|web-app-manifest)[^.]*\.png$/.test(name)) {
        write(file, png(icon(readFileSync(file).readUInt32BE(16), "prod")))
      }
    }
  }
  const images = path.join(packages, "ui/src/assets/images")
  for (const name of readdirSync(images)) {
    if (/^social-share[^.]*\.png$/.test(name)) write(path.join(images, name), share())
  }
  const identity = path.join(packages, "identity")
  for (const name of readdirSync(identity)) {
    if (name.endsWith(".png")) {
      const file = path.join(identity, name)
      write(file, png(icon(readFileSync(file).readUInt32BE(16))))
    }
  }
  write(path.join(identity, "mark.svg"), artSvg(faceArt()))
  copyFileSync(path.join(identity, "mark.svg"), path.join(identity, "mark-light.svg"))
  console.log("icons written")
}

function sheet(): Image {
  const image = blank(640)
  for (let y = 0; y < 640; y++)
    for (let x = 0; x < 640; x++) put(image, x, y, y < 320 ? [243, 243, 243] : [28, 28, 28])
  for (const top of [0, 320]) {
    let left = 10
    for (const size of [16, 20, 24, 32, 40, 48, 64, 256]) {
      const one = icon(size)
      const at = size === 256 ? { x: 10, y: top + 90 } : { x: left, y: top + 10 }
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const i = (y * size + x) * 4
          const alpha = one.rgba[i + 3]! / 255
          if (!alpha) continue
          const under = ((at.y + y) * 640 + at.x + x) * 4
          put(
            image,
            at.x + x,
            at.y + y,
            [0, 1, 2].map((c) => Math.round(one.rgba[i + c]! * alpha + image.rgba[under + c]! * (1 - alpha))),
          )
        }
      left += size + 16
    }
    const dev = icon(128, "dev")
    for (let y = 0; y < 128; y++)
      for (let x = 0; x < 128; x++) {
        const i = (y * 128 + x) * 4
        if (dev.rgba[i + 3]) put(image, 300 + x, top + 110 + y, [dev.rgba[i]!, dev.rgba[i + 1]!, dev.rgba[i + 2]!])
      }
  }
  return image
}
