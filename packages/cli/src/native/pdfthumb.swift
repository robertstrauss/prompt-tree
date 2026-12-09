// A long-lived page renderer: reads "path\tpage\twidth\tout\n" lines on stdin, writes a JPEG of that
// page `width` px wide to `out`, answers "ok\n" or "err <why>\n". Keeps the last few PDFs open.
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

var open: [String: CGPDFDocument] = [:]
var order: [String] = []
func doc(_ p: String) -> CGPDFDocument? {
  if let d = open[p] { return d }
  guard let d = CGPDFDocument(URL(fileURLWithPath: p) as CFURL) else { return nil }
  open[p] = d; order.append(p)
  if order.count > 16 { open.removeValue(forKey: order.removeFirst()) }
  return d
}
setvbuf(stdout, nil, _IOLBF, 0)
while let line = readLine() {
  let f = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
  guard f.count == 4, let n = Int(f[1]), let w = Int(f[2]), w > 0, w <= 4096 else { print("err bad request"); continue }
  autoreleasepool {
    guard let d = doc(f[0]), let page = d.page(at: n) else { print("err no page"); return }
    let box = page.getBoxRect(.cropBox)
    let rot = page.rotationAngle % 180 != 0
    let pw = rot ? box.height : box.width, ph = rot ? box.width : box.height
    let s = CGFloat(w) / pw, W = w, H = Int((ph * s).rounded())
    guard let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { print("err ctx"); return }
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
    ctx.interpolationQuality = .high
    // (not getDrawingTransform: it never scales up, so a page drawn wider than its size in points sat
    // small in the middle of the image)
    ctx.translateBy(x: CGFloat(W) / 2, y: CGFloat(H) / 2)
    ctx.rotate(by: -CGFloat(page.rotationAngle) * .pi / 180)
    ctx.scaleBy(x: s, y: s)
    ctx.translateBy(x: -box.midX, y: -box.midY)
    ctx.clip(to: box)
    ctx.drawPDFPage(page)
    guard let img = ctx.makeImage(), let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: f[3]) as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { print("err encode"); return }
    CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
    print(CGImageDestinationFinalize(dest) ? "ok" : "err write")
  }
}
