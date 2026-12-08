// Harness Editor の人物の切り抜き（macOS 14 以上の Vision・VNGenerateForegroundInstanceMaskRequest）。
// 元は codex-image の cutout.swift。サムネの AI（harness-editor thumbnail cutout）が使う。
// 使い方:
//   harness-cutout --check                            動くかだけ確かめる → {"ok":true,"version":1}
//   harness-cutout <入力画像> <出力.png> <見比べ.jpg>    入力と同じ大きさの透過 PNG と、左に元・右に切り抜き（赤紫の地）の見比べ画像を作る
// 終了コード: 0 成功 / 1 引数が違う・画像を読めない / 2 人物が見つからない / 3 切り抜きに失敗
// 標準出力は JSON 1 行。instances は写っている人物の数。
// 前景（VNGenerateForegroundInstanceMaskRequest）は人物以外の物も拾うので、前景があるだけでは人物とみなさない。
// 人の矩形・顔・体の骨格のどれも見つからなければ NO_PERSON。いれば、人物のインスタンスと重なる前景だけを切り抜く。
import Foundation
import Vision
import CoreImage
import ImageIO
import UniformTypeIdentifiers

func reply(_ object: [String: Any], _ code: Int32) -> Never {
  let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
  exit(code)
}
func fail(_ code: String, _ message: String, _ status: Int32) -> Never { reply(["ok": false, "code": code, "message": message], status) }
func write(_ image: CGImage, to url: URL, type: UTType, options: [CFString: Any] = [:]) -> Bool {
  guard let destination = CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil) else { return false }
  CGImageDestinationAddImage(destination, image, options as CFDictionary)
  return CGImageDestinationFinalize(destination)
}

/// 前景のインスタンスのうち、画素の半分以上が人物の領域に入っている物の番号。人物以外の物（バッグ・スクリーン・小物）を外す。
/// どちらのマスクも画像全体を引き伸ばした格子なので、0〜1 の位置で突き合わせる。人物の領域が取れず絞れない時は前景を全部使う。
func foregroundOfPeople(_ foreground: VNInstanceMaskObservation, _ people: VNInstanceMaskObservation?) -> IndexSet {
  guard let people = people else { return foreground.allInstances }
  let fg = foreground.instanceMask, pm = people.instanceMask
  CVPixelBufferLockBaseAddress(fg, .readOnly); CVPixelBufferLockBaseAddress(pm, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(pm, .readOnly); CVPixelBufferUnlockBaseAddress(fg, .readOnly) }
  guard let fgBase = CVPixelBufferGetBaseAddress(fg), let pmBase = CVPixelBufferGetBaseAddress(pm) else { return foreground.allInstances }
  let fw = CVPixelBufferGetWidth(fg), fh = CVPixelBufferGetHeight(fg), fStride = CVPixelBufferGetBytesPerRow(fg)
  let pw = CVPixelBufferGetWidth(pm), ph = CVPixelBufferGetHeight(pm), pStride = CVPixelBufferGetBytesPerRow(pm)
  var total = [Int: Int](), inside = [Int: Int]()
  for y in 0..<fh {
    let fRow = fgBase.advanced(by: y * fStride).assumingMemoryBound(to: UInt8.self)
    let pRow = pmBase.advanced(by: min(ph - 1, y * ph / fh) * pStride).assumingMemoryBound(to: UInt8.self)
    for x in 0..<fw where fRow[x] != 0 {
      let label = Int(fRow[x])
      total[label, default: 0] += 1
      if pRow[min(pw - 1, x * pw / fw)] != 0 { inside[label, default: 0] += 1 }
    }
  }
  let kept = IndexSet(foreground.allInstances.filter { label in
    guard let all = total[label], all > 0 else { return false }
    return Double(inside[label] ?? 0) / Double(all) >= 0.5
  })
  return kept.isEmpty ? foreground.allInstances : kept
}

let args = CommandLine.arguments
if args.count == 2 && args[1] == "--check" {
  _ = VNGenerateForegroundInstanceMaskRequest()
  _ = VNGeneratePersonInstanceMaskRequest(); _ = VNDetectHumanRectanglesRequest(); _ = VNDetectFaceRectanglesRequest(); _ = VNDetectHumanBodyPoseRequest()
  reply(["ok": true, "version": 1], 0)
}
guard args.count == 4 else { fail("BAD_INPUT", "引数は <入力画像> <出力.png> <見比べ.jpg> です", 1) }
let source = URL(fileURLWithPath: args[1]), output = URL(fileURLWithPath: args[2]), compare = URL(fileURLWithPath: args[3])
guard let image = CIImage(contentsOf: source) else { fail("BAD_INPUT", "画像を読めません", 1) }
let request = VNGenerateForegroundInstanceMaskRequest()
let personMaskRequest = VNGeneratePersonInstanceMaskRequest()
// 人物がいるかは、前景ではなく人物を探す 3 つの検出で決める。VNGeneratePersonInstanceMaskRequest は物にも反応するので判定には使わない（絞り込みだけ）。
let rectsRequest = VNDetectHumanRectanglesRequest(), facesRequest = VNDetectFaceRectanglesRequest(), poseRequest = VNDetectHumanBodyPoseRequest()
rectsRequest.upperBodyOnly = false
let handler = VNImageRequestHandler(ciImage: image)
do { try handler.perform([request, personMaskRequest, rectsRequest, facesRequest, poseRequest]) } catch { fail("FAILED", "人物を探せませんでした（\(error.localizedDescription)）", 3) }
// 骨格は信頼度 0.3 超の関節が 5 つ以上ある物だけを 1 人と数える。
let poses = (poseRequest.results ?? []).filter { pose in
  ((try? pose.recognizedPoints(.all)) ?? [:]).values.filter { $0.confidence > 0.3 }.count >= 5
}.count
let peopleCount = max(rectsRequest.results?.count ?? 0, facesRequest.results?.count ?? 0, poses)
guard peopleCount > 0, let observation = request.results?.first, !observation.allInstances.isEmpty else { fail("NO_PERSON", "人物が見つかりません", 2) }
let personInstances = foregroundOfPeople(observation, personMaskRequest.results?.first)
let masked: CIImage
do {
  let buffer = try observation.generateMaskedImage(ofInstances: personInstances, from: handler, croppedToInstancesExtent: false)
  masked = CIImage(cvPixelBuffer: buffer)
} catch { fail("FAILED", "切り抜けませんでした（\(error.localizedDescription)）", 3) }
let context = CIContext(), srgb = CGColorSpace(name: CGColorSpace.sRGB)!
guard let cutout = context.createCGImage(masked, from: masked.extent, format: .RGBA8, colorSpace: srgb) else { fail("FAILED", "画像を作れませんでした", 3) }
// 人物の範囲: 不透明度が 16 を超える画素の外接矩形（左上が原点の画素）。
let width = cutout.width, height = cutout.height
var pixels = [UInt8](repeating: 0, count: width * height * 4)
pixels.withUnsafeMutableBytes { raw in
  let bitmap = CGContext(data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: srgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  bitmap.draw(cutout, in: CGRect(x: 0, y: 0, width: width, height: height))
}
var minX = width, minY = height, maxX = -1, maxY = -1
for y in 0..<height {
  for x in 0..<width where pixels[(y * width + x) * 4 + 3] > 16 {
    if x < minX { minX = x }; if x > maxX { maxX = x }; if y < minY { minY = y }; if y > maxY { maxY = y }
  }
}
guard maxX >= 0 else { fail("NO_PERSON", "人物が見つかりません", 2) }
guard write(cutout, to: output, type: .png) else { fail("FAILED", "切り抜きを保存できませんでした", 3) }
// 見比べ: 長辺 800 に縮めた元のコマ（左）と、同じ大きさの切り抜きを赤紫の地に置いた物（右）。
let scale = min(1.0, 800.0 / Double(max(width, height)))
let w = max(1, Int((Double(width) * scale).rounded())), h = max(1, Int((Double(height) * scale).rounded()))
guard let original = context.createCGImage(image, from: image.extent, format: .RGBA8, colorSpace: srgb),
      let sheet = CGContext(data: nil, width: w * 2, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: srgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
else { fail("FAILED", "見比べの画像を作れませんでした", 3) }
sheet.interpolationQuality = .high
sheet.draw(original, in: CGRect(x: 0, y: 0, width: w, height: h))
sheet.setFillColor(red: 1, green: 0, blue: 1, alpha: 1)
sheet.fill(CGRect(x: w, y: 0, width: w, height: h))
sheet.draw(cutout, in: CGRect(x: w, y: 0, width: w, height: h))
guard let sheetImage = sheet.makeImage(), write(sheetImage, to: compare, type: .jpeg, options: [kCGImageDestinationLossyCompressionQuality: 0.85])
else { fail("FAILED", "見比べの画像を保存できませんでした", 3) }
reply(["ok": true, "instances": peopleCount, "width": width, "height": height,
       "bounds": ["x": minX, "y": minY, "width": maxX - minX + 1, "height": maxY - minY + 1]], 0)
