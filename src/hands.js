// Real-time hand tracking & gesture detection via MediaPipe HandLandmarker (CDN lazy-load)
// Gestures: 'pinch' (grab/throw), 'palm' (sleep on hand), 'gun' (finger pistol + trigger flick!)

const VISION_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18'

export class HandTracker {
  constructor() {
    this.landmarker = null
    this.loading = false
    this.ready = false
    this.lastVideoTime = -1
    this.prevThumbY = null
    this.prevIndexY = null
    this.triggerCooldown = 0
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
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      })
      this.ready = true
      this.loading = false
      return true
    } catch (err) {
      // Retry on CPU if GPU delegate fails (common on older phones)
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
          numHands: 1,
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
    if (video.currentTime === this.lastVideoTime) return null
    this.lastVideoTime = video.currentTime

    const res = this.landmarker.detectForVideo(video, performance.now())
    if (!res?.landmarks?.length) {
      this.prevThumbY = null
      this.prevIndexY = null
      return null
    }

    const raw = res.landmarks[0]
    const lm = raw.map(p => ({ x: mirrorX ? 1 - p.x : p.x, y: p.y, z: p.z }))

    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
    const wrist = lm[0]
    const handSize = Math.max(0.08, dist(wrist, lm[9])) // palm scale normalization

    const isExtended = (tipIdx, pipIdx) =>
      dist(wrist, lm[tipIdx]) > dist(wrist, lm[pipIdx]) * 1.16

    const indexExt  = isExtended(8, 6)
    const middleExt = isExtended(12, 10)
    const ringExt   = isExtended(16, 14)
    const pinkyExt  = isExtended(20, 18)
    const thumbExt  = dist(lm[4], lm[17]) > dist(lm[3], lm[17]) * 1.12

    const pinchDist = dist(lm[4], lm[8]) / handSize
    const thumbUpDist = dist(lm[4], lm[5]) / handSize

    let gesture = 'idle'
    let fired = false

    // 1. Pinch / Grab: thumb tip close to index tip
    if (pinchDist < 0.42) {
      gesture = 'pinch'
    }
    // 2. Finger Gun: index extended, middle/ring/pinky curled, thumb up/out
    else if (indexExt && !middleExt && !ringExt && !pinkyExt) {
      gesture = 'gun'
      // Detect trigger pull: thumb drops sharply OR index jerks upward/recoil!
      const thumbVel = this.prevThumbY !== null ? (lm[4].y - this.prevThumbY) / Math.max(0.01, dt) : 0
      const indexVel = this.prevIndexY !== null ? (this.prevIndexY - lm[8].y) / Math.max(0.01, dt) : 0
      if (this.triggerCooldown <= 0 && (thumbVel > 0.75 || indexVel > 0.95 || thumbUpDist < 0.42)) {
        fired = true
        this.triggerCooldown = 0.55
      }
    }
    // 3. Open flat palm: all 4 fingers extended
    else if (indexExt && middleExt && ringExt && pinkyExt) {
      gesture = 'palm'
    }

    this.prevThumbY = lm[4].y
    this.prevIndexY = lm[8].y

    // Key anchor points (normalized 0..1 screen coords)
    const palmCenter = {
      x: (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5,
      y: (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5,
    }
    const pinchPoint = {
      x: (lm[4].x + lm[8].x) / 2,
      y: (lm[4].y + lm[8].y) / 2,
    }
    const gunAngle = Math.atan2(lm[8].y - lm[5].y, lm[8].x - lm[5].x)

    return {
      lm,
      gesture,
      fired,
      handSize,
      palmCenter,
      pinchPoint,
      indexTip: lm[8],
      indexMcp: lm[5],
      gunAngle,
      thumbExt,
    }
  }
}
