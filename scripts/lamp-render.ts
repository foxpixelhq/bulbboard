// Draws the menu bar lamp of mac/Bulbboard.swift as the app does, without the app: it compiles the two blocks of that
// file that draw it (`Lamp tokens` and `Lamp`) with a small main of its own, which renders each look into a bitmap at
// 1x and 2x for a light and a dark menu bar. test/menubar.test.ts reads the pixels (whole points, centred); for a look
// at them, this writes PNGs of the lamp on a bar and a sheet of all of them, enlarged:
//
//   node scripts/lamp-render.ts <folder>
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..');

export const SWIFTC = ['/usr/bin/swiftc', '/usr/local/bin/swiftc'].find((p) => existsSync(p)) ?? null;
export const LOOKS = ['busy', 'waiting', 'quiet'] as const;

/** One look drawn at one scale on one bar: the alpha of every pixel, row by row from the top, and its red channel. */
export interface Drawn {
  look: string;
  scale: number;
  dark: boolean;
  width: number;
  height: number;
  alpha: number[][];
  red: number[][];
}

const MAIN = String.raw`
import AppKit

let barWidth: CGFloat = 40
let barHeight: CGFloat = 22
let looks: [Lamp] = [.busy, .waiting, .quiet]

/// A bitmap of w x h points at the scale, drawn by body in points, the origin at the bottom left.
func render(_ w: CGFloat, _ h: CGFloat, scale: Int, _ body: () -> Void) -> NSBitmapImageRep {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(w) * scale, pixelsHigh: Int(h) * scale, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  rep.size = NSSize(width: w, height: h)
  let ctx = NSGraphicsContext(bitmapImageRep: rep)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = ctx
  // The rep's size is in points and its pixels are scale times as many, so the context already draws in points.
  body()
  NSGraphicsContext.restoreGraphicsState()
  return rep
}

/// The lamp alone on a clear ground: black ink, as a template image is drawn.
func lampOnly(_ look: Lamp, scale: Int, dark: Bool) -> NSBitmapImageRep {
  render(LampToken.outer, LampToken.outer, scale: scale) {
    look.draw(in: NSRect(x: 0, y: 0, width: LampToken.outer, height: LampToken.outer), dark: dark, ink: .black)
  }
}

/// The lamp on a menu bar, where macOS draws a template white on a dark bar.
func onBar(_ look: Lamp, scale: Int, dark: Bool) -> NSBitmapImageRep {
  render(barWidth, barHeight, scale: scale) {
    (dark ? NSColor(srgbRed: 0.16, green: 0.16, blue: 0.18, alpha: 1) : NSColor(srgbRed: 0.93, green: 0.93, blue: 0.94, alpha: 1)).setFill()
    NSRect(x: 0, y: 0, width: barWidth, height: barHeight).fill()
    let side = LampToken.outer
    look.draw(in: NSRect(x: (barWidth - side) / 2, y: (barHeight - side) / 2, width: side, height: side), dark: dark, ink: dark ? .white : .black)
  }
}

func png(_ rep: NSBitmapImageRep, _ path: String) {
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

let args = CommandLine.arguments
if args[1] == "analyze" {
  var out: [[String: Any]] = []
  for look in looks {
    for scale in [1, 2] {
      for dark in [false, true] {
        let rep = lampOnly(look, scale: scale, dark: dark)
        var alpha: [[Double]] = [], red: [[Double]] = []
        for y in 0..<rep.pixelsHigh {
          var a: [Double] = [], r: [Double] = []
          for x in 0..<rep.pixelsWide {
            let c = rep.colorAt(x: x, y: y)!.usingColorSpace(.deviceRGB)!
            a.append((Double(c.alphaComponent) * 1000).rounded() / 1000)
            r.append((Double(c.redComponent) * 1000).rounded() / 1000)
          }
          alpha.append(a); red.append(r)
        }
        out.append(["look": look.rawValue, "scale": scale, "dark": dark, "width": rep.pixelsWide, "height": rep.pixelsHigh, "alpha": alpha, "red": red])
      }
    }
  }
  print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
} else if args[1] == "png" {
  let dir = args[2]
  let names = ["busy": "working", "waiting": "calling", "quiet": "quiet"]
  for look in looks {
    for dark in [false, true] {
      png(onBar(look, scale: 2, dark: dark), "\(dir)/menubar-lamp-\(names[look.rawValue]!)-\(dark ? "dark" : "light")@2x.png")
    }
  }
  // A sheet of all six, each pixel of the 2x image drawn as a 6 x 6 square, with the look's name above its column.
  let zoom = 6, cell = Int(barWidth) * 2 * zoom, rows = Int(barHeight) * 2 * zoom, gap = 24, head = 40
  let sheet = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 3 * cell + 4 * gap, pixelsHigh: head + 2 * rows + 3 * gap, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  let ctx = NSGraphicsContext(bitmapImageRep: sheet)!
  NSGraphicsContext.current = ctx
  ctx.imageInterpolation = .none
  NSColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 1).setFill()
  NSRect(x: 0, y: 0, width: sheet.pixelsWide, height: sheet.pixelsHigh).fill()
  for (column, look) in looks.enumerated() {
    let x = gap + column * (cell + gap)
    let label = NSAttributedString(string: ["Working", "Calling", "Quiet"][column] + " (2x, enlarged 6x)", attributes: [.font: NSFont.systemFont(ofSize: 22), .foregroundColor: NSColor.white])
    label.draw(at: NSPoint(x: x, y: sheet.pixelsHigh - head + 6))
    for (row, dark) in [false, true].enumerated() {
      let image = onBar(look, scale: 2, dark: dark)
      let top = sheet.pixelsHigh - head - gap - row * (rows + gap)
      for py in 0..<image.pixelsHigh {
        for px in 0..<image.pixelsWide {
          image.colorAt(x: px, y: py)!.setFill()
          NSRect(x: x + px * zoom, y: top - (py + 1) * zoom, width: zoom, height: zoom).fill()
        }
      }
    }
  }
  NSGraphicsContext.restoreGraphicsState()
  png(sheet, "\(dir)/menubar-lamp-sheet.png")
}
`;

/** The two blocks of mac/Bulbboard.swift that draw the lamp, as the file has them now. */
export function lampSource(swift = readFileSync(path.join(ROOT, 'mac', 'Bulbboard.swift'), 'utf8')): string {
  const slice = (begin: string, end: string) => {
    const from = swift.indexOf(begin);
    const to = swift.indexOf(end);
    if (from < 0 || to < from) throw new Error(`mac/Bulbboard.swift has no "${begin}" … "${end}" block`);
    return swift.slice(from, to + end.length);
  };
  return `import AppKit\n${slice('// Lamp tokens: begin.', '// Lamp tokens: end.')}\n${slice('// Lamp: begin.', '// Lamp: end.')}\n${MAIN}`;
}

/** Compiles the harness into `dir` (its own folder: swiftc leaves temporary folders in TMPDIR) and gives its path. */
export async function compileHarness(dir: string, swift?: string): Promise<string> {
  if (!SWIFTC) throw new Error('no swiftc here');
  mkdirSync(path.join(dir, 'tmp'), { recursive: true });
  writeFileSync(path.join(dir, 'main.swift'), lampSource(swift));
  const binary = path.join(dir, 'lamp-render');
  await run(SWIFTC, ['-o', binary, path.join(dir, 'main.swift')], { timeout: 120_000, env: { ...process.env, TMPDIR: path.join(dir, 'tmp') } });
  return binary;
}

/** Every look at 1x and 2x on a light and a dark bar, as the pixels the app's drawing makes. */
export async function drawAll(binary: string): Promise<Drawn[]> {
  const { stdout } = await run(binary, ['analyze'], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout) as Drawn[];
}

if (import.meta.main) {
  const out = process.argv[2];
  if (!out) {
    console.error('Usage: node scripts/lamp-render.ts <folder for the PNGs>');
    process.exit(2);
  }
  const work = path.join(out, '.build');
  mkdirSync(out, { recursive: true });
  const binary = await compileHarness(work);
  await run(binary, ['png', out], { timeout: 60_000 });
  console.log(`PNGs of the menu bar lamp are in ${out}`);
}
