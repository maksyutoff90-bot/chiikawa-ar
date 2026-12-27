import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { HandTracker } from './hands.js'

// ============================================================
// Chiikawa AR — Pet, Hand-Feed, Grab & Throw (Returns!)
// Real 3D model + Waddle_In_Place / Idle_Breathe animations
// ============================================================

const FOODS = [
  { id: 'berry',   emoji: '🍓', label: 'Клубничка', hunger: 22, love: 8 },
  { id: 'cake',    emoji: '🍰', label: 'Тортик',    hunger: 32, love: 14 },
  { id: 'onigiri', emoji: '🍙', label: 'Онигири',   hunger: 28, love: 10 },
]

const $ = id => document.getElementById(id)
const videoEl = $('camVideo')
const stageEl = $('stage')
const fallbackBg = $('fallbackBg')
const handFxCanvas = $('handFx')
const handFxCtx = handFxCanvas.getContext('2d')
const gestureBadge = $('gestureBadge')
const gesturesBtn = $('gesturesBtn')
const flipCamBtn = $('flipCamBtn')
const loadingEl = $('loading')
const statusMsg = $('statusMsg')
const startOverlay = $('startOverlay')
const startCamBtn = $('startCamBtn')
const startCozyBtn = $('startCozyBtn')
const camToggleBtn = $('camToggleBtn')
const muteBtn = $('muteBtn')
const centerBtn = $('centerBtn')
const loveEl = $('loveEl')
const hungerEl = $('hungerEl')
const throwsEl = $('throwsEl')
const feedTray = $('feedTray')
const foodGhost = $('foodGhost')
const grabRing = $('grabRing')
const modeBtns = [...document.querySelectorAll('[data-mode]')]
const foodBtns = [...document.querySelectorAll('[data-food]')]

// ============================================================
// State
// ============================================================
let mode = 'grab' // 'pet' | 'feed' | 'grab'
let selectedFood = FOODS[0]
let camActive = false
let camStream = null
let facingMode = 'environment'
let gesturesEnabled = true
const handTracker = new HandTracker()
let muted = false
let love = 80
let hunger = 78
let throwsCount = 0

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)) }

function updateHud() {
  loveEl.textContent = `💖 ${Math.round(love)}%`
  hungerEl.textContent = `🍓 ${Math.round(hunger)}%`
  throwsEl.textContent = `🎾 ${throwsCount}`
}
updateHud()

let toastTimer = 0
function say(msg, dur = 2.4) {
  statusMsg.textContent = msg
  statusMsg.classList.add('show')
  toastTimer = dur
}

function vibrate(ms = 20) {
  try { navigator.vibrate?.(ms) } catch (_) {}
}

// ============================================================
// Web Audio Cute SFX
// ============================================================
let audioCtx = null
function ensureAudio() {
  if (muted) return null
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext
    if (AC) audioCtx = new AC()
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
  return audioCtx
}

function tone(freq, dur = 0.1, type = 'sine', vol = 0.08, delay = 0, slideTo = null) {
  const ctx = ensureAudio()
  if (!ctx) return
  const t0 = ctx.currentTime + delay
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, t0)
  if (slideTo !== null) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur)
  gain.gain.setValueAtTime(0.0001, t0)
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.015)
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start(t0)
  osc.stop(t0 + dur + 0.02)
}

const SFX = {
  beep()   { tone(660, 0.06, 'triangle', 0.055, 0, 760) },
  pet()    { tone(523, 0.09, 'sine', 0.07, 0); tone(659, 0.11, 'sine', 0.07, 0.07); tone(784, 0.13, 'sine', 0.06, 0.14) },
  eat()    { tone(420, 0.07, 'triangle', 0.08, 0, 560); tone(470, 0.07, 'triangle', 0.08, 0.12, 620); tone(590, 0.12, 'sine', 0.08, 0.24) },
  grab()   { tone(420, 0.08, 'sine', 0.07, 0, 680) },
  throw()  { tone(520, 0.16, 'triangle', 0.07, 0, 240) },
  boing()  { tone(190, 0.14, 'sine', 0.1, 0, 340); tone(260, 0.1, 'sine', 0.06, 0.08, 210) },
  arrive() { tone(587, 0.1, 'sine', 0.07, 0); tone(784, 0.14, 'triangle', 0.07, 0.09) },
  pew()    { tone(960, 0.11, 'square', 0.055, 0, 260); tone(1240, 0.08, 'sine', 0.04, 0.02, 420) },
  dodge()  { tone(320, 0.12, 'triangle', 0.07, 0, 880) },
  zzz()    { tone(330, 0.25, 'sine', 0.04, 0, 290) },
}

// ============================================================
// Camera AR Backdrop
// ============================================================
async function startCamera(nextFacing = facingMode) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    say('Камера недоступна — включён уютный фон 🌳', 3.0)
    useFallbackBg()
    return false
  }
  if (camStream) {
    camStream.getTracks().forEach(t => t.stop())
    camStream = null
  }
  facingMode = nextFacing
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    })
    videoEl.srcObject = camStream
    await videoEl.play()
    camActive = true
    videoEl.hidden = false
    videoEl.classList.toggle('mirror', facingMode === 'user')
    fallbackBg.classList.add('hidden')
    camToggleBtn.textContent = '📷 AR'
    flipCamBtn.hidden = false
    if (gesturesEnabled && !handTracker.ready && !handTracker.loading) {
      gestureBadge.hidden = false
      gestureBadge.textContent = '✋ Загружаю трекинг рук…'
      handTracker.init().then(ok => {
        gestureBadge.textContent = ok
          ? '✋ Покажи руку: щипок / ладонь / пистолетик'
          : '✋ Трекинг рук недоступен'
      })
    }
    say('AR включён! Покажи руку в камеру или играй тапом 💖', 3.2)
    return true
  } catch (_) {
    say('Нет доступа к камере — включён уютный фон 🌳', 3.0)
    useFallbackBg()
    return false
  }
}

function stopCamera() {
  if (camStream) {
    camStream.getTracks().forEach(t => t.stop())
    camStream = null
  }
  camActive = false
  videoEl.hidden = true
  flipCamBtn.hidden = true
  gestureBadge.hidden = true
  handFxCtx.clearRect(0, 0, handFxCanvas.width, handFxCanvas.height)
  useFallbackBg()
}

function useFallbackBg() {
  fallbackBg.classList.remove('hidden')
  camToggleBtn.textContent = '🌳 Фон'
}

// ============================================================
// Transparent Three.js Scene
// ============================================================
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1.08
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFSoftShadowMap
renderer.setClearColor(0x000000, 0)
stageEl.appendChild(renderer.domElement)

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100)
camera.position.set(0, 1.85, 5.1)
camera.lookAt(0, 0.68, 0)

function resize() {
  const w = Math.max(1, stageEl.clientWidth)
  const h = Math.max(1, stageEl.clientHeight)
  renderer.setSize(w, h, false)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  handFxCanvas.width = w
  handFxCanvas.height = h
}
resize()
new ResizeObserver(resize).observe(stageEl)

// Lighting
const hemi = new THREE.HemisphereLight(0xfffaf4, 0xf2d9e4, 1.45)
scene.add(hemi)
const keyLight = new THREE.DirectionalLight(0xfff4df, 1.65)
keyLight.position.set(4, 8, 6)
keyLight.castShadow = true
keyLight.shadow.mapSize.set(1024, 1024)
keyLight.shadow.camera.left = -5
keyLight.shadow.camera.right = 5
keyLight.shadow.camera.top = 5
keyLight.shadow.camera.bottom = -5
keyLight.shadow.bias = -0.0005
scene.add(keyLight)
const rimLight = new THREE.DirectionalLight(0xffcde1, 0.65)
rimLight.position.set(-4, 3, -3)
scene.add(rimLight)

// Invisible AR shadow-catcher floor plane
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(18, 18),
  new THREE.ShadowMaterial({ opacity: 0.28 })
)
shadowPlane.rotation.x = -Math.PI / 2
shadowPlane.receiveShadow = true
scene.add(shadowPlane)

// Subtle ground ring under Chiikawa's "home" return spot
const homeRing = new THREE.Mesh(
  new THREE.RingGeometry(0.48, 0.56, 36),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false })
)
homeRing.rotation.x = -Math.PI / 2
homeRing.position.y = 0.01
scene.add(homeRing)

// ============================================================
// Sprite Particles (hearts, sparkles, stars, crumbs, dust)
// ============================================================
function makeEmojiTex(emoji, size = 128) {
  const c = document.createElement('canvas')
  c.width = size; c.height = size
  const g = c.getContext('2d')
  g.font = `${Math.floor(size * 0.72)}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(emoji, size / 2, size / 2 + size * 0.04)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

const PTEX = {
  heart:   makeEmojiTex('💖'),
  star:    makeEmojiTex('⭐'),
  sparkle: makeEmojiTex('✨'),
  crumb:   makeEmojiTex('🍓'),
  puff:    makeEmojiTex('☁️'),
  zzz:     makeEmojiTex('💤'),
  panic:   makeEmojiTex('💦'),
  hands:   makeEmojiTex('🙌'),
  shock:   makeEmojiTex('😲'),
}

const particles = []
function spawnParticle(x, y, z, kind = 'heart', opts = {}) {
  const mat = new THREE.SpriteMaterial({
    map: PTEX[kind] || PTEX.sparkle,
    transparent: true,
    opacity: 1,
    depthWrite: false,
  })
  const sp = new THREE.Sprite(mat)
  const s = opts.scale || (0.28 + Math.random() * 0.16)
  sp.scale.setScalar(s)
  sp.position.set(x, y, z)
  scene.add(sp)
  particles.push({
    mesh: sp,
    vx: opts.vx ?? (Math.random() - 0.5) * 1.1,
    vy: opts.vy ?? (0.9 + Math.random() * 1.0),
    vz: opts.vz ?? (Math.random() - 0.5) * 0.8,
    life: opts.life ?? (0.9 + Math.random() * 0.6),
    maxLife: opts.life ?? (0.9 + Math.random() * 0.6),
    baseScale: s,
    wob: Math.random() * 6.28,
  })
}

function burst(x, y, z, kind = 'heart', count = 6) {
  for (let i = 0; i < count; i++) spawnParticle(x, y, z, kind)
}

// ============================================================
// Real 3D Chiikawa + Physics State Machine
// ============================================================
const pet = {
  root: new THREE.Group(),
  model: null,
  mixer: null,
  walkAction: null,
  idleAction: null,
  activeAction: null,
  pos: new THREE.Vector3(0, 0, 0),
  vel: new THREE.Vector3(0, 0, 0),
  yaw: 0,
  tiltX: 0,
  tiltZ: 0,
  state: 'idle', // idle | held | thrown | stunned | returning | eating | palm_sleep | scared | dodge
  stateTimer: 0,
  bounces: 0,
  hopPhase: 0,
  squash: 1,
  targetScale: 1,
  curScale: 1,
  dodgeDir: 1,
  height: 1.25,
  ready: false,
}
scene.add(pet.root)

const blobShadow = new THREE.Mesh(
  new THREE.CircleGeometry(0.46, 24),
  new THREE.MeshBasicMaterial({ color: 0x261420, transparent: true, opacity: 0.24, depthWrite: false })
)
blobShadow.rotation.x = -Math.PI / 2
blobShadow.position.y = 0.015
scene.add(blobShadow)

function setAnim(kind, speed = 1) {
  if (!pet.mixer) return
  const next = kind === 'walk' ? (pet.walkAction || pet.idleAction) : (pet.idleAction || pet.walkAction)
  if (!next) return
  if (next !== pet.activeAction) {
    if (pet.activeAction) pet.activeAction.fadeOut(0.14)
    next.reset().setEffectiveWeight(1).fadeIn(0.14).play()
    pet.activeAction = next
  }
  pet.activeAction.timeScale = speed
}

new GLTFLoader().load(
  './models/chiikawa.glb',
  gltf => {
    const m = gltf.scene
    const b0 = new THREE.Box3().setFromObject(m)
    const sz = new THREE.Vector3()
    b0.getSize(sz)
    const sc = sz.y > 0 ? pet.height / sz.y : 1
    m.scale.setScalar(sc)
    m.updateMatrixWorld(true)
    const b1 = new THREE.Box3().setFromObject(m)
    const c1 = new THREE.Vector3()
    b1.getCenter(c1)
    m.position.set(-c1.x, -b1.min.y, -c1.z)
    m.traverse(o => {
      if (o.isMesh) {
        o.castShadow = true
        o.receiveShadow = true
        if (o.material) { o.material.side = THREE.FrontSide; o.material.needsUpdate = true }
      }
    })
    pet.model = m
    pet.root.add(m)

    if (gltf.animations?.length) {
      pet.mixer = new THREE.AnimationMixer(m)
      for (const clip of gltf.animations) {
        const nm = clip.name.toLowerCase()
        if (nm.includes('in_place') || nm.includes('inplace')) pet.walkAction = pet.mixer.clipAction(clip)
        else if (nm.includes('waddle') && !pet.walkAction) pet.walkAction = pet.mixer.clipAction(clip)
        else if (nm.includes('idle')) pet.idleAction = pet.mixer.clipAction(clip)
      }
      setAnim('idle', 1)
    }
    pet.ready = true
    loadingEl.classList.add('hide')
  },
  undefined,
  err => {
    console.error('chiikawa.glb error:', err)
    loadingEl.textContent = 'Не удалось загрузить 3D модель'
  }
)

// ============================================================
// Helper: 3D projection & hit test
// ============================================================
const raycaster = new THREE.Raycaster()
const pointerNDC = new THREE.Vector2()

function getPetScreenCenter() {
  const v = new THREE.Vector3(pet.pos.x, pet.pos.y + 0.65, pet.pos.z)
  v.project(camera)
  const rect = renderer.domElement.getBoundingClientRect()
  return {
    x: rect.left + (v.x * 0.5 + 0.5) * rect.width,
    y: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
  }
}

function hitPet(clientX, clientY) {
  if (!pet.model) return false
  const rect = renderer.domElement.getBoundingClientRect()
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1
  raycaster.setFromCamera(pointerNDC, camera)
  return raycaster.intersectObject(pet.model, true).length > 0
}

function screenToPlane(clientX, clientY, planeZ = 0) {
  const rect = renderer.domElement.getBoundingClientRect()
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1
  raycaster.setFromCamera(pointerNDC, camera)
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -planeZ)
  const out = new THREE.Vector3()
  raycaster.ray.intersectPlane(plane, out)
  return out
}

// ============================================================
// Interactions: Pet, Grab & Throw, Hand-Feed
// ============================================================
let pointerActive = false
let lastPX = 0, lastPY = 0
let petRubAccum = 0
let petHeartCooldown = 0
let dragSamples = []
let heldPlaneZ = 0

function doPetEffect() {
  love = clamp(love + 2.4, 0, 100)
  pet.squash = 0.88
  pet.hopPhase = Math.max(pet.hopPhase, 0.55)
  burst(pet.pos.x, pet.pos.y + 1.08, pet.pos.z, 'heart', 2)
  if (petHeartCooldown <= 0) {
    SFX.pet()
    vibrate(14)
    petHeartCooldown = 0.42
    say('Мурр… Чиикава любит, когда его гладят! 💖', 1.8)
  }
  updateHud()
}

renderer.domElement.addEventListener('pointerdown', e => {
  ensureAudio()
  if (!pet.ready) return
  if (!hitPet(e.clientX, e.clientY)) return

  pointerActive = true
  lastPX = e.clientX
  lastPY = e.clientY
  petRubAccum = 0
  renderer.domElement.setPointerCapture?.(e.pointerId)

  if (mode === 'grab' && (pet.state === 'idle' || pet.state === 'returning' || pet.state === 'stunned')) {
    pet.state = 'held'
    pet.vel.set(0, 0, 0)
    heldPlaneZ = Math.max(-2.2, Math.min(0.6, pet.pos.z))
    dragSamples = [{ x: pet.pos.x, y: pet.pos.y, t: performance.now() }]
    SFX.grab()
    vibrate(25)
    grabRing.hidden = false
    grabRing.style.left = `${e.clientX}px`
    grabRing.style.top = `${e.clientY}px`
    say('Отпусти со взмахом, чтобы бросить! Он прибежит обратно 🐾', 2.2)
  } else if (mode === 'pet') {
    doPetEffect()
  }
})

renderer.domElement.addEventListener('pointermove', e => {
  if (!pointerActive || !pet.ready) return
  const dx = e.clientX - lastPX
  const dy = e.clientY - lastPY
  lastPX = e.clientX
  lastPY = e.clientY

  if (pet.state === 'held') {
    const pt = screenToPlane(e.clientX, e.clientY, heldPlaneZ)
    const tx = clamp(pt.x, -2.9, 2.9)
    const ty = clamp(pt.y - 0.52, 0.28, 2.8)
    pet.tiltZ = clamp((pet.pos.x - tx) * 1.4, -0.45, 0.45)
    pet.pos.x += (tx - pet.pos.x) * 0.55
    pet.pos.y += (ty - pet.pos.y) * 0.55
    grabRing.style.left = `${e.clientX}px`
    grabRing.style.top = `${e.clientY}px`

    const now = performance.now()
    dragSamples.push({ x: pet.pos.x, y: pet.pos.y, t: now })
    if (dragSamples.length > 8) dragSamples.shift()
  } else if (mode === 'pet' && hitPet(e.clientX, e.clientY)) {
    petRubAccum += Math.hypot(dx, dy)
    if (petRubAccum > 26) {
      petRubAccum = 0
      doPetEffect()
    }
  }
})

function releasePointer() {
  if (!pointerActive) return
  pointerActive = false
  grabRing.hidden = true

  if (pet.state === 'held') {
    let vx = 0, vy = 2.6
    const now = performance.now()
    const recent = dragSamples.filter(s => now - s.t < 160)
    if (recent.length >= 2) {
      const a = recent[0], b = recent[recent.length - 1]
      const dt = Math.max(0.02, (b.t - a.t) / 1000)
      vx = clamp((b.x - a.x) / dt * 0.85, -8.5, 8.5)
      vy = clamp((b.y - a.y) / dt * 0.72, 1.4, 9.2)
    }
    const speed = Math.hypot(vx, vy)
    // Gentle drop vs real throw!
    const vz = speed > 2.4 ? -clamp(speed * 0.58, 1.4, 5.2) : -0.8
    pet.vel.set(vx, vy, vz)
    pet.state = 'thrown'
    pet.bounces = 0
    throwsCount++
    love = clamp(love + 5, 0, 100)
    updateHud()
    SFX.throw()
    vibrate(20)
    say('Уииии! Полетели! 🎾', 1.9)
  }
}
renderer.domElement.addEventListener('pointerup', releasePointer)
renderer.domElement.addEventListener('pointercancel', releasePointer)

// ============================================================
// Hand-Feeding (Drag Food Pill to Chiikawa's Mouth!)
// ============================================================
let draggingFood = false
let foodNearPet = false

function beginFoodDrag(e) {
  ensureAudio()
  draggingFood = true
  foodNearPet = false
  foodGhost.textContent = selectedFood.emoji
  foodGhost.hidden = false
  foodGhost.style.left = `${e.clientX}px`
  foodGhost.style.top = `${e.clientY}px`
  SFX.beep()
  e.preventDefault()
}

function moveFoodDrag(e) {
  if (!draggingFood) return
  foodGhost.style.left = `${e.clientX}px`
  foodGhost.style.top = `${e.clientY}px`
  const pc = getPetScreenCenter()
  const d = Math.hypot(e.clientX - pc.x, e.clientY - pc.y)
  foodNearPet = d < 92
  foodGhost.classList.toggle('near', foodNearPet)
  if (foodNearPet && pet.state === 'idle') {
    pet.hopPhase = Math.max(pet.hopPhase, 0.35)
  }
}

function endFoodDrag(e) {
  if (!draggingFood) return
  draggingFood = false
  foodGhost.hidden = true
  foodGhost.classList.remove('near')

  const pc = getPetScreenCenter()
  const d = Math.hypot(e.clientX - pc.x, e.clientY - pc.y)
  if (d < 110 && pet.ready) {
    pet.state = 'eating'
    pet.stateTimer = 1.25
    pet.hopPhase = 0.9
    hunger = clamp(hunger + selectedFood.hunger, 0, 100)
    love = clamp(love + selectedFood.love, 0, 100)
    updateHud()
    SFX.eat()
    vibrate([18, 40, 18])
    burst(pet.pos.x, pet.pos.y + 0.95, pet.pos.z, 'heart', 5)
    burst(pet.pos.x, pet.pos.y + 0.85, pet.pos.z, 'crumb', 4)
    say(`Ням-ням! ${selectedFood.label} — объедение! ${selectedFood.emoji}`, 2.5)
  } else {
    say('Поднеси вкусняшку прямо к ротику Чиикавы! 🍓', 2.0)
  }
}

feedTray.addEventListener('pointerdown', e => {
  const btn = e.target.closest('[data-food]')
  if (!btn) return
  const f = FOODS.find(x => x.id === btn.dataset.food)
  if (f) {
    selectedFood = f
    foodBtns.forEach(b => b.classList.toggle('active', b === btn))
  }
  beginFoodDrag(e)
})
window.addEventListener('pointermove', moveFoodDrag)
window.addEventListener('pointerup', endFoodDrag)
window.addEventListener('pointercancel', endFoodDrag)

// ============================================================
// UI Buttons
// ============================================================
function setMode(next) {
  mode = next
  modeBtns.forEach(b => b.classList.toggle('active', b.dataset.mode === next))
  feedTray.hidden = next !== 'feed'
  if (next === 'pet') say('Гладь пальцем по Чиикаве! 💖', 2.2)
  else if (next === 'feed') say('Потяни вкусняшку к ротику Чиикавы! 🍓', 2.4)
  else say('Хватай Чиикаву, носи в руке и кидай — он вернётся! 🤚', 2.6)
  SFX.beep()
}
modeBtns.forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)))

startCamBtn.addEventListener('click', async () => {
  ensureAudio()
  startOverlay.hidden = true
  await startCamera()
})
startCozyBtn.addEventListener('click', () => {
  ensureAudio()
  startOverlay.hidden = true
  useFallbackBg()
  say('Уютный режим включён! Глади, корми или кидай Чиикаву 💖', 3.0)
})

camToggleBtn.addEventListener('click', async () => {
  ensureAudio()
  if (camActive) stopCamera()
  else await startCamera()
})

flipCamBtn.addEventListener('click', async () => {
  ensureAudio()
  await startCamera(facingMode === 'environment' ? 'user' : 'environment')
})

gesturesBtn.addEventListener('click', async () => {
  ensureAudio()
  gesturesEnabled = !gesturesEnabled
  gesturesBtn.textContent = gesturesEnabled ? '✋ Жесты' : '✋ Выкл'
  if (gesturesEnabled && camActive) {
    gestureBadge.hidden = false
    if (!handTracker.ready && !handTracker.loading) {
      gestureBadge.textContent = '✋ Загружаю трекинг рук…'
      const ok = await handTracker.init()
      gestureBadge.textContent = ok
        ? '✋ Покажи руку: щипок / ладонь / пистолетик'
        : '✋ Трекинг рук недоступен'
    }
  } else {
    gestureBadge.hidden = true
    handFxCtx.clearRect(0, 0, handFxCanvas.width, handFxCanvas.height)
  }
  SFX.beep()
})

muteBtn.addEventListener('click', () => {
  muted = !muted
  muteBtn.textContent = muted ? '🔇' : '🔊'
  if (!muted) SFX.beep()
})

centerBtn.addEventListener('click', () => {
  ensureAudio()
  pet.pos.set(0, 0, 0)
  pet.vel.set(0, 0, 0)
  pet.tiltX = 0
  pet.tiltZ = 0
  pet.yaw = 0
  pet.state = 'idle'
  pet.hopPhase = 0.8
  SFX.arrive()
  say('Чиикава снова прямо перед тобой! ✨', 1.8)
})

// ============================================================
// Hand Gesture FX (Cartoon Pistol, Palm Pillow, Laser Pews)
// ============================================================
let handHoldingPet = false
let handGrabSamples = []
let handSleepZzzTimer = 0
let handPanicTimer = 0
const pews = [] // 2D glowing heart-laser shots
let muzzleFlash = 0

function fireFingerGun(hand) {
  const W = handFxCanvas.width, H = handFxCanvas.height
  const mx = hand.indexTip.x * W
  const my = hand.indexTip.y * H
  const dx = Math.cos(hand.gunAngle)
  const dy = Math.sin(hand.gunAngle)
  pews.push({ x: mx, y: my, vx: dx * 980, vy: dy * 980, life: 0.7 })
  muzzleFlash = 0.16
  SFX.pew()
  vibrate(18)

  // Chiikawa ALWAYS hilariously dodges every shot!
  if (pet.ready && pet.state !== 'held' && pet.state !== 'thrown') {
    const dir = pet.pos.x > 0.6 ? -1 : (pet.pos.x < -0.6 ? 1 : (Math.random() > 0.5 ? 1 : -1))
    pet.dodgeDir = dir
    pet.state = 'dodge'
    pet.stateTimer = 0.55
    pet.vel.set(dir * 3.8, 3.6, -0.3)
    pet.bounces = 0
    SFX.dodge()
    burst(pet.pos.x, pet.pos.y + 1.05, pet.pos.z, 'shock', 1)
    burst(pet.pos.x, pet.pos.y + 0.3, pet.pos.z, 'puff', 3)
    say('Вжух! Чиикава увернулся! 😲💨', 1.6)
  }
}

function drawHandOverlay(hand, dt) {
  const ctx = handFxCtx
  const W = handFxCanvas.width, H = handFxCanvas.height
  ctx.clearRect(0, 0, W, H)

  // Draw flying heart-laser pews
  for (let i = pews.length - 1; i >= 0; i--) {
    const p = pews[i]
    p.x += p.vx * dt
    p.y += p.vy * dt
    p.life -= dt
    if (p.life <= 0) { pews.splice(i, 1); continue }
    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.rotate(Math.atan2(p.vy, p.vx))
    ctx.fillStyle = '#ff5c99'
    ctx.shadowColor = '#ff8fab'
    ctx.shadowBlur = 16
    ctx.beginPath()
    ctx.roundRect(-24, -6, 48, 12, 6)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.roundRect(-14, -3, 28, 6, 3)
    ctx.fill()
    ctx.restore()
  }

  if (muzzleFlash > 0) muzzleFlash = Math.max(0, muzzleFlash - dt)
  if (!hand) return

  // Subtle pastel dots on fingertips
  ctx.save()
  ctx.fillStyle = 'rgba(255,255,255,0.65)'
  ;[4, 8, 12, 16, 20].forEach(i => {
    const p = hand.lm[i]
    ctx.beginPath()
    ctx.arc(p.x * W, p.y * H, 4.5, 0, Math.PI * 2)
    ctx.fill()
  })
  ctx.restore()

  if (hand.gesture === 'pinch') {
    const px = hand.pinchPoint.x * W, py = hand.pinchPoint.y * H
    ctx.save()
    ctx.strokeStyle = handHoldingPet ? '#ff6b9e' : 'rgba(255,255,255,0.9)'
    ctx.lineWidth = 4
    ctx.setLineDash([8, 6])
    ctx.beginPath()
    ctx.arc(px, py, handHoldingPet ? 34 : 26, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  } else if (hand.gesture === 'palm') {
    const px = hand.palmCenter.x * W, py = hand.palmCenter.y * H
    const grad = ctx.createRadialGradient(px, py, 8, px, py, 68)
    grad.addColorStop(0, 'rgba(255,245,250,0.75)')
    grad.addColorStop(0.6, 'rgba(255,190,220,0.35)')
    grad.addColorStop(1, 'rgba(255,190,220,0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(px, py, 68, 0, Math.PI * 2)
    ctx.fill()
  } else if (hand.gesture === 'gun') {
    // Cute pastel cartoon heart-blaster anchored to your hand!
    const bx = hand.indexMcp.x * W
    const by = hand.indexMcp.y * H
    const len = Math.max(82, hand.handSize * Math.min(W, H) * 0.95)
    ctx.save()
    ctx.translate(bx, by)
    ctx.rotate(hand.gunAngle)
    if (Math.cos(hand.gunAngle) < 0) ctx.scale(1, -1)

    // Grip
    ctx.fillStyle = '#a98cff'
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 4
    ctx.beginPath()
    ctx.roundRect(-len * 0.24, -len * 0.04, len * 0.26, len * 0.44, 12)
    ctx.fill()
    ctx.stroke()

    // Barrel
    ctx.fillStyle = '#ff85b3'
    ctx.beginPath()
    ctx.roundRect(-len * 0.22, -len * 0.18, len * 0.98, len * 0.28, 14)
    ctx.fill()
    ctx.stroke()

    // Gold stripe & muzzle nozzle
    ctx.fillStyle = '#ffe066'
    ctx.beginPath()
    ctx.roundRect(len * 0.02, -len * 0.11, len * 0.48, len * 0.1, 6)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.roundRect(len * 0.72, -len * 0.15, len * 0.11, len * 0.22, 5)
    ctx.fill()

    // Heart emblem
    ctx.font = `${Math.round(len * 0.24)}px "Segoe UI Emoji","Apple Color Emoji",sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('💖', len * 0.24, -len * 0.04)

    // Muzzle flash
    if (muzzleFlash > 0) {
      ctx.fillStyle = '#fff3a8'
      ctx.shadowColor = '#ff6b9e'
      ctx.shadowBlur = 24
      ctx.beginPath()
      ctx.arc(len * 0.9, -len * 0.04, len * 0.22 * (muzzleFlash / 0.16), 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }
}

function handleHandGestures(dt) {
  if (!camActive || !gesturesEnabled || !handTracker.ready) {
    drawHandOverlay(null, dt)
    return
  }
  const hand = handTracker.detect(videoEl, facingMode === 'user', dt)
  drawHandOverlay(hand, dt)

  if (!hand) {
    if (handHoldingPet) {
      handHoldingPet = false
      // Release throw from hand!
      let vx = 0, vy = 2.8
      const now = performance.now()
      const rec = handGrabSamples.filter(s => now - s.t < 180)
      if (rec.length >= 2) {
        const a = rec[0], b = rec[rec.length - 1]
        const dtt = Math.max(0.02, (b.t - a.t) / 1000)
        vx = clamp((b.x - a.x) / dtt * 0.85, -8, 8)
        vy = clamp((b.y - a.y) / dtt * 0.72, 1.5, 8.8)
      }
      pet.vel.set(vx, vy, -clamp(Math.hypot(vx, vy) * 0.45, 0.8, 4.2))
      pet.state = 'thrown'
      pet.bounces = 0
      throwsCount++
      updateHud()
      SFX.throw()
    }
    if (pet.state === 'palm_sleep' || pet.state === 'scared') {
      pet.targetScale = 1
      pet.state = 'returning'
    }
    gestureBadge.textContent = '✋ Покажи руку: щипок / ладонь / пистолетик'
    return
  }

  const W = handFxCanvas.width, H = handFxCanvas.height

  if (hand.gesture === 'pinch') {
    gestureBadge.textContent = '🤏 Щипок — возьми и брось Чиикаву!'
    const px = hand.pinchPoint.x * W, py = hand.pinchPoint.y * H
    const pt = screenToPlane(px, py, 0)
    if (!handHoldingPet && pet.ready && pet.state !== 'thrown') {
      const pc = getPetScreenCenter()
      if (Math.hypot(px - pc.x, py - pc.y) < 120) {
        handHoldingPet = true
        pet.state = 'held'
        pet.targetScale = 1
        handGrabSamples = []
        SFX.grab()
        vibrate(20)
      }
    }
    if (handHoldingPet) {
      pet.tiltZ = clamp((pet.pos.x - pt.x) * 1.4, -0.45, 0.45)
      pet.pos.x += (clamp(pt.x, -2.8, 2.8) - pet.pos.x) * 0.55
      pet.pos.y += (clamp(pt.y - 0.45, 0.2, 2.8) - pet.pos.y) * 0.55
      handGrabSamples.push({ x: pet.pos.x, y: pet.pos.y, t: performance.now() })
      if (handGrabSamples.length > 8) handGrabSamples.shift()
    }
  } else {
    if (handHoldingPet) {
      handHoldingPet = false
      let vx = 0, vy = 2.8
      const now = performance.now()
      const rec = handGrabSamples.filter(s => now - s.t < 180)
      if (rec.length >= 2) {
        const a = rec[0], b = rec[rec.length - 1]
        const dtt = Math.max(0.02, (b.t - a.t) / 1000)
        vx = clamp((b.x - a.x) / dtt * 0.85, -8, 8)
        vy = clamp((b.y - a.y) / dtt * 0.72, 1.5, 8.8)
      }
      pet.vel.set(vx, vy, -clamp(Math.hypot(vx, vy) * 0.45, 0.8, 4.2))
      pet.state = 'thrown'
      pet.bounces = 0
      throwsCount++
      updateHud()
      SFX.throw()
    }

    if (hand.gesture === 'palm') {
      gestureBadge.textContent = '✋ Ладонь — Чиикава уснул на твоей руке 💤'
      const px = hand.palmCenter.x * W, py = hand.palmCenter.y * H
      const pt = screenToPlane(px, py, 0)
      if (pet.ready && pet.state !== 'thrown' && pet.state !== 'held') {
        pet.state = 'palm_sleep'
        pet.targetScale = 0.72
        pet.pos.x += (clamp(pt.x, -2.5, 2.5) - pet.pos.x) * Math.min(1, dt * 6)
        pet.pos.y += (clamp(pt.y - 0.08, 0.05, 2.4) - pet.pos.y) * Math.min(1, dt * 6)
        pet.pos.z += (0 - pet.pos.z) * Math.min(1, dt * 6)
        handSleepZzzTimer -= dt
        if (handSleepZzzTimer <= 0) {
          spawnParticle(pet.pos.x + 0.2, pet.pos.y + 0.88, pet.pos.z, 'zzz', { scale: 0.34, vy: 0.55, vx: 0.18, life: 1.5 })
          handSleepZzzTimer = 1.05
        }
      }
    } else if (hand.gesture === 'gun') {
      gestureBadge.textContent = '👉 Пистолетик! Дёрни пальцем, чтобы выстрелить!'
      if (pet.ready && pet.state !== 'thrown' && pet.state !== 'held' && pet.state !== 'dodge') {
        pet.state = 'scared'
        pet.targetScale = 1
        handPanicTimer -= dt
        if (handPanicTimer <= 0) {
          spawnParticle(pet.pos.x, pet.pos.y + 1.28, pet.pos.z, 'hands', { scale: 0.34, vy: 0.35, life: 0.7 })
          spawnParticle(pet.pos.x + (Math.random() > 0.5 ? 0.35 : -0.35), pet.pos.y + 0.95, pet.pos.z, 'panic', { scale: 0.24, vy: 0.5, life: 0.65 })
          handPanicTimer = 0.65
        }
      }
      if (hand.fired) {
        fireFingerGun(hand)
      }
    } else {
      gestureBadge.textContent = '✋ Покажи руку: щипок / ладонь / пистолетик'
      if (pet.state === 'palm_sleep' || pet.state === 'scared') {
        pet.targetScale = 1
        pet.state = 'returning'
      }
    }
  }
}

// ============================================================
// Main Loop
// ============================================================
let last = performance.now()
let hudTimer = 0

function lerpAngle(cur, target, alpha) {
  let d = target - cur
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return cur + d * Math.min(1, alpha)
}

function tick(now) {
  requestAnimationFrame(tick)
  const dt = Math.min(0.05, (now - last) / 1000)
  last = now
  const t = now * 0.001

  if (toastTimer > 0) {
    toastTimer -= dt
    if (toastTimer <= 0) statusMsg.classList.remove('show')
  }
  if (petHeartCooldown > 0) petHeartCooldown -= dt

  // Gentle hunger decay
  hudTimer += dt
  if (hudTimer > 3.5) {
    hudTimer = 0
    hunger = clamp(hunger - 0.5, 0, 100)
    updateHud()
  }

  let extraY = 0
  if (pet.ready) {
    if (pet.state === 'idle') {
      setAnim('idle', 1)
      pet.yaw = lerpAngle(pet.yaw, Math.sin(t * 0.7) * 0.16, dt * 4)
      pet.tiltX *= 0.85
      pet.tiltZ *= 0.85
    } else if (pet.state === 'held') {
      setAnim('walk', 1.8) // Cute kicking/wiggling legs while held in your hand!
      pet.yaw = lerpAngle(pet.yaw, Math.sin(t * 8) * 0.25, dt * 8)
      pet.tiltX = 0.18 + Math.sin(t * 10) * 0.08
    } else if (pet.state === 'thrown') {
      setAnim('walk', 2.0)
      pet.vel.y -= 14.5 * dt
      pet.pos.addScaledVector(pet.vel, dt)
      pet.yaw += dt * 7.5
      pet.tiltX = Math.sin(t * 14) * 0.35

      // Keep inside visible AR bounds
      if (pet.pos.x < -3.0) { pet.pos.x = -3.0; pet.vel.x = Math.abs(pet.vel.x) * 0.65 }
      if (pet.pos.x > 3.0)  { pet.pos.x = 3.0;  pet.vel.x = -Math.abs(pet.vel.x) * 0.65 }
      if (pet.pos.z < -4.5) { pet.pos.z = -4.5; pet.vel.z = Math.abs(pet.vel.z) * 0.65 }
      if (pet.pos.z > 1.2)  { pet.pos.z = 1.2;  pet.vel.z = -Math.abs(pet.vel.z) * 0.65 }

      if (pet.pos.y <= 0) {
        pet.pos.y = 0
        pet.bounces++
        pet.squash = 0.72
        burst(pet.pos.x, 0.15, pet.pos.z, 'puff', 4)
        SFX.boing()
        vibrate(18)
        if (Math.abs(pet.vel.y) > 2.2 && pet.bounces <= 2) {
          pet.vel.y = Math.abs(pet.vel.y) * 0.38
          pet.vel.x *= 0.65
          pet.vel.z *= 0.65
        } else {
          pet.vel.set(0, 0, 0)
          pet.state = 'stunned'
          pet.stateTimer = 0.55
          pet.tiltX = 0
          pet.tiltZ = 0
        }
      }
    } else if (pet.state === 'stunned') {
      setAnim('idle', 1.4)
      pet.tiltZ = Math.sin(t * 28) * 0.14
      pet.stateTimer -= dt
      if (pet.stateTimer <= 0) {
        pet.tiltZ = 0
        pet.state = 'returning'
        say('Бегу обратно к тебе! 🐾', 2.0)
      }
    } else if (pet.state === 'returning') {
      setAnim('walk', 1.65)
      const dx = -pet.pos.x
      const dz = -pet.pos.z
      const dist = Math.hypot(dx, dz)
      if (dist < 0.12) {
        pet.pos.set(0, 0, 0)
        pet.state = 'idle'
        pet.hopPhase = 1.0
        SFX.arrive()
        burst(0, 1.1, 0, 'heart', 5)
        say('Я вернулся! Поиграем ещё? 💖', 2.2)
      } else {
        const speed = 1.95
        const step = Math.min(dist, speed * dt)
        pet.pos.x += (dx / dist) * step
        pet.pos.z += (dz / dist) * step
        pet.yaw = lerpAngle(pet.yaw, Math.atan2(dx, dz), dt * 10)
      }
    } else if (pet.state === 'eating') {
      setAnim('idle', 1.4)
      pet.yaw = lerpAngle(pet.yaw, 0, dt * 6)
      extraY = Math.abs(Math.sin(t * 14)) * 0.08
      pet.squash = 1 + Math.sin(t * 16) * 0.05
      pet.stateTimer -= dt
      if (pet.stateTimer <= 0) {
        pet.state = 'idle'
      }
    } else if (pet.state === 'palm_sleep') {
      setAnim('idle', 0.5)
      pet.yaw = lerpAngle(pet.yaw, 0.25, dt * 4)
      pet.tiltX = lerpAngle(pet.tiltX, -0.1, dt * 4)
      pet.tiltZ = lerpAngle(pet.tiltZ, 0.22, dt * 4)
    } else if (pet.state === 'scared') {
      setAnim('idle', 0.8)
      pet.yaw = lerpAngle(pet.yaw, 0, dt * 8)
      pet.tiltZ = Math.sin(t * 36) * 0.09
      extraY = Math.abs(Math.sin(t * 12)) * 0.05
    } else if (pet.state === 'dodge') {
      setAnim('walk', 2.2)
      pet.vel.y -= 15.0 * dt
      pet.pos.addScaledVector(pet.vel, dt)
      pet.pos.x = clamp(pet.pos.x, -2.8, 2.8)
      pet.tiltZ = -pet.dodgeDir * 0.35
      pet.yaw = lerpAngle(pet.yaw, pet.dodgeDir * 0.5, dt * 10)
      if (pet.pos.y <= 0) {
        pet.pos.y = 0
        pet.vel.set(0, 0, 0)
        pet.tiltZ = 0
        pet.stateTimer -= dt
        if (pet.stateTimer <= 0) {
          pet.state = 'returning'
        }
      }
    }

    handleHandGestures(dt)

    // Smooth scale & spring squash
    pet.curScale += (pet.targetScale - pet.curScale) * Math.min(1, dt * 8)
    pet.squash += (1 - pet.squash) * Math.min(1, dt * 10)
    if (pet.hopPhase > 0) {
      pet.hopPhase = Math.max(0, pet.hopPhase - dt * 2.4)
      extraY += Math.sin(pet.hopPhase * Math.PI) * 0.28
    }

    pet.root.position.set(pet.pos.x, pet.pos.y + extraY, pet.pos.z)
    pet.root.rotation.set(pet.tiltX, pet.yaw, pet.tiltZ)
    const inv = 1 / Math.sqrt(pet.squash)
    pet.root.scale.set(inv * pet.curScale, pet.squash * pet.curScale, inv * pet.curScale)

    blobShadow.position.set(pet.pos.x, 0.015, pet.pos.z)
    const shScale = clamp(1 - pet.pos.y * 0.16, 0.35, 1.05)
    blobShadow.scale.setScalar(shScale)
    blobShadow.material.opacity = clamp(0.24 - pet.pos.y * 0.05, 0.06, 0.24)

    if (pet.mixer) pet.mixer.update(dt)
  }

  // Particles update
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i]
    p.life -= dt
    if (p.life <= 0) {
      scene.remove(p.mesh)
      p.mesh.material.dispose()
      particles.splice(i, 1)
      continue
    }
    p.mesh.position.x += (p.vx + Math.sin(t * 4 + p.wob) * 0.22) * dt
    p.mesh.position.y += p.vy * dt
    p.mesh.position.z += p.vz * dt
    const k = p.life / p.maxLife
    p.mesh.material.opacity = Math.min(1, k * 1.4)
  }

  renderer.render(scene, camera)
}

requestAnimationFrame(tick)
