// Improved real-time 2-hand tracking & gesture detection via MediaPipe HandLandmarker
// Enhancements:
// - Majority-vote temporal smoothing (stops flickering between gestures)
// - Pinch hysteresis (holds Chiikawa steadily while carrying!)
// - Angle/dot-product finger extension check (works at any hand tilt!)
// - Lower indoor-lighting confidence thresholds
// - Smoother twirl, clap, gun trigger, thumbs_up/down & OK detection

const VISION_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18'

export class HandTracker {
  constructor() {
    this.landmarker = null
    this.loading = false
    this.ready = false
    this.lastVideoTime = -1
    this.prevThumbY = null
    this.prevIndexY = null
    this.prevClapDist = null
    this.triggerCooldown = 0
    this.clapCooldown = 0
    this.bubbleCooldown = 0
    this.indexHistory = []
    this.gestureHistory = []
    this.stableGesture = 'idle'
    this.pinchLocked = false
  }

  async init() {
    if (this.ready) return true
    if (this.loading) return false
    this.loading = true
    try {
      const mod = await import(/* @vite-ignore */ `${VISION_CDN}/vision_bundle.mjs`)
      const vision = await mod.FilesetResolver.forVisionTasks(`${VISION_CDN}/wasm`)
      this.landmarker = await mod.HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.45,
        minHandPresenceConfidence: 0.45,
        minTrackingConfidence: 0.42,
      })
      this.ready = true
      this.loading = false
      return true
    } catch (err) {
      try {
        const mod = await import(/* @vite-ignore */ `${VISION_CDN}/vision_bundle.mjs`)
        const vision = await mod.FilesetResolver.forVisionTasks(`${VISION_CDN}/wasm`)
        this.landmarker = await mod.HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath:
              'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.42,
        })
        this.ready = true
        this.loading = false
        return true
      } catch (err2) {
        console.warn('HandTracker init failed:', err, err2)
        this.loading = false
        return false
      }
    }
  }

  smoothGesture(raw) {
    // Instant gestures bypass smoothing delay
    if (raw === 'clap' || raw === 'pinch') {
      this.gestureHistory = [raw, raw, raw]
      this.stableGesture = raw
      return raw
    }
    this.gestureHistory.push(raw)
    if (this.gestureHistory.length > 6) this.gestureHistory.shift()

    const counts = {}
    let best = this.stableGesture
    let bestN = 0
    for (const g of this.gestureHistory) {
      counts[g] = (counts[g] || 0) + 1
      if (counts[g] > bestN) {
        bestN = counts[g]
        best = g
      }
    }
    if (bestN >= 3) this.stableGesture = best
    return this.stableGesture
  }

  detect(video, mirrorX = false, dt = 0.016) {
    if (!this.ready || !this.landmarker || video.readyState < 2) return null
    if (this.triggerCooldown > 0) this.triggerCooldown -= dt
    if (this.clapCooldown > 0) this.clapCooldown -= dt
    if (this.bubbleCooldown > 0) this.bubbleCooldown -= dt
    if (video.currentTime === this.lastVideoTime) return null
    this.lastVideoTime = video.currentTime

    const res = this.landmarker.detectForVideo(video, performance.now())
    if (!res?.landmarks?.length) {
      this.prevThumbY = null
      this.prevIndexY = null
      this.prevClapDist = null
      this.indexHistory = []
      this.gestureHistory = []
      this.stableGesture = 'idle'
      this.pinchLocked = false
      return null
    }

    const hands = res.landmarks.map(raw =>
      raw.map(p => ({ x: mirrorX ? 1 - p.x : p.x, y: p.y, z: p.z }))
    )

    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
    const getPalm = lm => ({
      x: (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5,
      y: (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5,
    })

    // Angle-based finger straightness + wrist distance (works at any tilt!)
    const isExt = (lm, mcp, pip, tip) => {
      const w = lm[0]
      const byDist = dist(w, lm[tip]) > dist(w, lm[pip]) * 1.12
      const v1x = lm[pip].x - lm[mcp].x, v1y = lm[pip].y - lm[mcp].y
      const v2x = lm[tip].x - lm[pip].x, v2y = lm[tip].y - lm[pip].y
      const l1 = Math.hypot(v1x, v1y) || 1
      const l2 = Math.hypot(v2x, v2y) || 1
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2)
      return byDist && dot > 0.35
    }

    const lm = hands[0]
    const handSize = Math.max(0.075, dist(lm[0], lm[9]))
    const palmCenter = getPalm(lm)
    const pinchPoint = { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 }
    const gunAngle = Math.atan2(lm[8].y - lm[5].y, lm[8].x - lm[5].x)

    // --------------------------------------------------------
    // Two-hand gestures: Heart & Clap
    // --------------------------------------------------------
    if (hands.length >= 2) {
      const h2 = hands[1]
      const p1 = palmCenter
      const p2 = getPalm(h2)
      const palmDist = dist(p1, p2)

      const idxTouch = dist(lm[8], h2[8])
      const thmTouch = dist(lm[4], h2[4])
      if (idxTouch < 0.14 && thmTouch < 0.14 && palmDist > 0.08) {
        this.pinchLocked = false
        return {
          lm, allHands: hands, gesture: this.smoothGesture('heart'),
          fired: false, spawnBubble: false,
          handSize, palmCenter: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
          pinchPoint, indexTip: lm[8], indexMcp: lm[5], gunAngle,
        }
      }

      const closing = this.prevClapDist !== null && (this.prevClapDist - palmDist) / Math.max(0.01, dt) > 0.36
      this.prevClapDist = palmDist
      if (palmDist < 0.24 && this.clapCooldown <= 0 && (closing || palmDist < 0.16)) {
        this.clapCooldown = 0.85
        this.pinchLocked = false
        return {
          lm, allHands: hands, gesture: 'clap',
          fired: false, spawnBubble: false,
          handSize, palmCenter: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
          pinchPoint, indexTip: lm[8], indexMcp: lm[5], gunAngle,
        }
      }
    } else {
      this.prevClapDist = null
    }

    // --------------------------------------------------------
    // Single-hand gestures
    // --------------------------------------------------------
    const indexExt  = isExt(lm, 5, 6, 8)
    const middleExt = isExt(lm, 9, 10, 12)
    const ringExt   = isExt(lm, 13, 14, 16)
    const pinkyExt  = isExt(lm, 17, 18, 20)
    const pinchDist = dist(lm[4], lm[8]) / handSize
    const thumbUpDist = dist(lm[4], lm[5]) / handSize

    const allCurled = !indexExt && !middleExt && !ringExt && !pinkyExt
    const thumbDY = (lm[4].y - lm[2].y) / handSize
    const thumbDX = Math.abs(lm[4].x - lm[2].x) / handSize

    // Track index finger motion for twirl detection
    const now = performance.now()
    this.indexHistory.push({ x: lm[8].x, y: lm[8].y, t: now })
    while (this.indexHistory.length && now - this.indexHistory[0].t > 600) {
      this.indexHistory.shift()
    }
    let isTwirling = false
    if (indexExt && !middleExt && !ringExt && !pinkyExt && this.indexHistory.length >= 5) {
      let minX = 1, maxX = 0, minY = 1, maxY = 0, pathLen = 0
      for (let i = 0; i < this.indexHistory.length; i++) {
        const pt = this.indexHistory[i]
        if (pt.x < minX) minX = pt.x
        if (pt.x > maxX) maxX = pt.x
        if (pt.y < minY) minY = pt.y
        if (pt.y > maxY) maxY = pt.y
        if (i > 0) pathLen += dist(this.indexHistory[i - 1], pt)
      }
      if (maxX - minX > 0.055 && maxY - minY > 0.055 && pathLen > 0.28) {
        isTwirling = true
      }
    }

    // Pinch hysteresis: easier to keep holding once grabbed
    const pinchEnter = 0.44
    const pinchExit = 0.56
    const isPinchingNow = this.pinchLocked ? pinchDist < pinchExit : pinchDist < pinchEnter

    let rawGesture = 'idle'
    let fired = false
    let spawnBubble = false

    if (pinchDist < 0.44 && middleExt && (ringExt || pinkyExt)) {
      this.pinchLocked = false
      rawGesture = 'ok'
      if (this.bubbleCooldown <= 0) {
        spawnBubble = true
        this.bubbleCooldown = 0.65
      }
    } else if (isPinchingNow && !middleExt) {
      this.pinchLocked = true
      rawGesture = 'pinch'
    } else {
      this.pinchLocked = false
      if (indexExt && pinkyExt && !middleExt && !ringExt) {
        rawGesture = 'rock'
      } else if (allCurled && thumbDY < -0.28 && Math.abs(thumbDY) > thumbDX * 0.85) {
        rawGesture = 'thumbs_up'
      } else if (allCurled && thumbDY > 0.28 && Math.abs(thumbDY) > thumbDX * 0.85) {
        rawGesture = 'thumbs_down'
      } else if (indexExt && !middleExt && !ringExt && !pinkyExt) {
        if (isTwirling) {
          rawGesture = 'twirl'
        } else {
          const idxDx = lm[8].x - lm[5].x
          const idxDy = lm[8].y - lm[5].y
          const pointingUp = idxDy < -handSize * 0.52 && Math.abs(idxDx) < Math.abs(idxDy) * 0.62
          if (pointingUp) {
            rawGesture = 'one'
          } else {
            rawGesture = 'gun'
            const thumbVel = this.prevThumbY !== null ? (lm[4].y - this.prevThumbY) / Math.max(0.01, dt) : 0
            const indexVel = this.prevIndexY !== null ? (this.prevIndexY - lm[8].y) / Math.max(0.01, dt) : 0
            if (this.triggerCooldown <= 0 && (thumbVel > 0.6 || indexVel > 0.78 || thumbUpDist < 0.44)) {
              fired = true
              this.triggerCooldown = 0.5
            }
          }
        }
      } else if (allCurled) {
        rawGesture = 'fist'
      } else if (indexExt && middleExt && ringExt && pinkyExt) {
        rawGesture = 'palm'
      }
    }

    this.prevThumbY = lm[4].y
    this.prevIndexY = lm[8].y

    const gesture = this.smoothGesture(rawGesture)

    return {
      lm,
      allHands: hands,
      gesture,
      fired,
      spawnBubble,
      handSize,
      palmCenter,
      pinchPoint,
      indexTip: lm[8],
      indexMcp: lm[5],
      gunAngle,
      thumbExt: Math.abs(thumbDY) > 0.22,
    }
  }
}
