// Real-time 2-hand tracking & funny gesture detection via MediaPipe HandLandmarker
// Supports: pinch, palm, gun (+flick), rock, thumbs_up, thumbs_down, ok, fist, one, twirl, clap, heart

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
    this.indexHistory = [] // for detecting circular finger twirl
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
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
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

    // Primary hand
    const lm = hands[0]
    const wrist = lm[0]
    const handSize = Math.max(0.08, dist(wrist, lm[9]))
    const isExt = (tip, pip) => dist(wrist, lm[tip]) > dist(wrist, lm[pip]) * 1.15
    const palmCenter = getPalm(lm)
    const pinchPoint = { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 }
    const gunAngle = Math.atan2(lm[8].y - lm[5].y, lm[8].x - lm[5].x)

    // --------------------------------------------------------
    // Two-hand gestures: Clap & Two-Hand Heart
    // --------------------------------------------------------
    if (hands.length >= 2) {
      const h2 = hands[1]
      const p1 = palmCenter
      const p2 = getPalm(h2)
      const palmDist = dist(p1, p2)

      // Heart: both index tips near each other AND both thumb tips near each other
      const idxTouch = dist(lm[8], h2[8])
      const thmTouch = dist(lm[4], h2[4])
      if (idxTouch < 0.12 && thmTouch < 0.12 && palmDist > 0.1) {
        return {
          lm, allHands: hands, gesture: 'heart', fired: false, spawnBubble: false,
          handSize, palmCenter: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
          pinchPoint, indexTip: lm[8], indexMcp: lm[5], gunAngle,
        }
      }

      // Clap: both palms brought close together quickly
      const closing = this.prevClapDist !== null && (this.prevClapDist - palmDist) / Math.max(0.01, dt) > 0.45
      this.prevClapDist = palmDist
      if (palmDist < 0.2 && this.clapCooldown <= 0 && (closing || palmDist < 0.14)) {
        this.clapCooldown = 0.9
        return {
          lm, allHands: hands, gesture: 'clap', fired: false, spawnBubble: false,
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
    const indexExt  = isExt(8, 6)
    const middleExt = isExt(12, 10)
    const ringExt   = isExt(16, 14)
    const pinkyExt  = isExt(20, 18)
    const pinchDist = dist(lm[4], lm[8]) / handSize
    const thumbUpDist = dist(lm[4], lm[5]) / handSize

    const allCurled = !indexExt && !middleExt && !ringExt && !pinkyExt
    const thumbDY = (lm[4].y - lm[2].y) / handSize

    // Track index finger motion for circular twirl detection
    const now = performance.now()
    this.indexHistory.push({ x: lm[8].x, y: lm[8].y, t: now })
    while (this.indexHistory.length && now - this.indexHistory[0].t > 550) {
      this.indexHistory.shift()
    }
    let isTwirling = false
    if (indexExt && !middleExt && !ringExt && !pinkyExt && this.indexHistory.length >= 6) {
      let minX = 1, maxX = 0, minY = 1, maxY = 0
      let pathLen = 0
      for (let i = 0; i < this.indexHistory.length; i++) {
        const pt = this.indexHistory[i]
        if (pt.x < minX) minX = pt.x
        if (pt.x > maxX) maxX = pt.x
        if (pt.y < minY) minY = pt.y
        if (pt.y > maxY) maxY = pt.y
        if (i > 0) pathLen += dist(this.indexHistory[i - 1], pt)
      }
      const boxW = maxX - minX, boxH = maxY - minY
      if (boxW > 0.07 && boxH > 0.07 && pathLen > 0.36) {
        isTwirling = true
      }
    }

    let gesture = 'idle'
    let fired = false
    let spawnBubble = false

    if (pinchDist < 0.38 && middleExt && ringExt && pinkyExt) {
      // OK sign: blows soap bubbles toward Chiikawa!
      gesture = 'ok'
      if (this.bubbleCooldown <= 0) {
        spawnBubble = true
        this.bubbleCooldown = 0.7
      }
    } else if (pinchDist < 0.42 && !middleExt) {
      // Pinch: grab & throw Chiikawa
      gesture = 'pinch'
    } else if (indexExt && pinkyExt && !middleExt && !ringExt) {
      // Rock horns: mini-disco party!
      gesture = 'rock'
    } else if (allCurled && thumbDY < -0.34) {
      // Thumbs up: happy flip & forgive sulking!
      gesture = 'thumbs_up'
    } else if (allCurled && thumbDY > 0.34) {
      // Thumbs down: Chiikawa sulks with back turned!
      gesture = 'thumbs_down'
    } else if (indexExt && !middleExt && !ringExt && !pinkyExt) {
      if (isTwirling) {
        gesture = 'twirl'
      } else {
        const idxDx = lm[8].x - lm[5].x
        const idxDy = lm[8].y - lm[5].y
        const pointingUp = idxDy < -handSize * 0.58 && Math.abs(idxDx) < Math.abs(idxDy) * 0.65
        if (pointingUp) {
          gesture = 'one'
        } else {
          gesture = 'gun'
          const thumbVel = this.prevThumbY !== null ? (lm[4].y - this.prevThumbY) / Math.max(0.01, dt) : 0
          const indexVel = this.prevIndexY !== null ? (this.prevIndexY - lm[8].y) / Math.max(0.01, dt) : 0
          if (this.triggerCooldown <= 0 && (thumbVel > 0.75 || indexVel > 0.95 || thumbUpDist < 0.42)) {
            fired = true
            this.triggerCooldown = 0.55
          }
        }
      }
    } else if (allCurled) {
      // Fist: Chiikawa runs & splats flat on the screen!
      gesture = 'fist'
    } else if (indexExt && middleExt && ringExt && pinkyExt) {
      // Open flat palm: sleep on hand
      gesture = 'palm'
    }

    this.prevThumbY = lm[4].y
    this.prevIndexY = lm[8].y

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
      thumbExt: Math.abs(thumbDY) > 0.25,
    }
  }
}
