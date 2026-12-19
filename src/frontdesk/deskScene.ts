/**
 * Procedural 3D front desk: a matte-ceramic & brushed-brass service bell and a vintage-modern
 * phone handset resting on a soft stone plinth. Loaded lazily (dynamic import) by FrontDesk.
 */
import * as THREE from 'three'

export type DeskMood = 'idle' | 'listening' | 'thinking' | 'speaking'
export interface DeskHandle {
  setMood(m: DeskMood): void
  ring(): void
  dispose(): void
}

const C = {
  ceramic: 0xf3ebdd,
  stone: 0xe3d8c6,
  brass: 0xb8925a,
  brassDark: 0x8d6a3c,
  ink: 0x2b2723,
  sage: 0x8a9a7b,
  terracotta: 0xc26a4a,
}

function shadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  const grd = g.createRadialGradient(64, 64, 4, 64, 64, 62)
  grd.addColorStop(0, 'rgba(70,52,34,0.38)')
  grd.addColorStop(0.6, 'rgba(70,52,34,0.12)')
  grd.addColorStop(1, 'rgba(70,52,34,0)')
  g.fillStyle = grd
  g.fillRect(0, 0, 128, 128)
  return new THREE.CanvasTexture(c)
}

export function createDeskScene(host: HTMLElement, onFail: () => void): DeskHandle | null {
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  } catch {
    return null
  }
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.08
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%'
  renderer.domElement.setAttribute('aria-hidden', 'true')
  host.appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50)
  camera.position.set(0, 2.5, 7.4)
  camera.lookAt(0, 0.55, 0)

  scene.add(new THREE.HemisphereLight(0xfff6ea, 0xd9c7ae, 1.25))
  const key = new THREE.DirectionalLight(0xfff1dc, 2.4)
  key.position.set(3.5, 6, 4)
  scene.add(key)
  const fill = new THREE.DirectionalLight(0xe8efe2, 0.55)
  fill.position.set(-4, 2.5, 2)
  scene.add(fill)
  const rim = new THREE.DirectionalLight(0xffffff, 0.8)
  rim.position.set(-2, 3, -5)
  scene.add(rim)

  const ceramic = new THREE.MeshStandardMaterial({ color: C.ceramic, roughness: 0.62, metalness: 0.02 })
  const stone = new THREE.MeshStandardMaterial({ color: C.stone, roughness: 0.85, metalness: 0 })
  const brass = new THREE.MeshStandardMaterial({ color: C.brass, roughness: 0.32, metalness: 0.9 })
  const brassDark = new THREE.MeshStandardMaterial({ color: C.brassDark, roughness: 0.4, metalness: 0.85 })
  const ink = new THREE.MeshStandardMaterial({ color: C.ink, roughness: 0.48, metalness: 0.05 })
  const sage = new THREE.MeshStandardMaterial({ color: C.sage, roughness: 0.6 })

  const root = new THREE.Group()
  scene.add(root)
  const float = new THREE.Group()
  root.add(float)

  // soft contact shadow under the plinth
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 3.4), new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }))
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = -0.62
  root.add(shadow)

  // plinth: rounded stone disc
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(2.15, 2.25, 0.34, 72), stone)
  plinth.position.y = -0.42
  float.add(plinth)
  const plinthTop = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.15, 0.04, 72), ceramic)
  plinthTop.position.y = -0.235
  float.add(plinthTop)

  // ---- service bell (left) ----
  const bell = new THREE.Group()
  bell.position.set(-0.78, -0.21, 0.1)
  float.add(bell)
  const bellBase = new THREE.Mesh(new THREE.CylinderGeometry(0.78, 0.84, 0.12, 64), brassDark)
  bellBase.position.y = 0.06
  bell.add(bellBase)
  const domeProfile = [
    new THREE.Vector2(0.0, 0.62),
    new THREE.Vector2(0.18, 0.6),
    new THREE.Vector2(0.4, 0.52),
    new THREE.Vector2(0.58, 0.36),
    new THREE.Vector2(0.68, 0.16),
    new THREE.Vector2(0.71, 0.1),
  ]
  const dome = new THREE.Mesh(new THREE.LatheGeometry(domeProfile, 72), brass)
  dome.position.y = 0.1
  bell.add(dome)
  const domeLip = new THREE.Mesh(new THREE.TorusGeometry(0.71, 0.035, 12, 72), brassDark)
  domeLip.rotation.x = Math.PI / 2
  domeLip.position.y = 0.2
  bell.add(domeLip)
  const plunger = new THREE.Group()
  plunger.position.y = 0.72
  bell.add(plunger)
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.14, 16), brassDark)
  stem.position.y = 0.05
  plunger.add(stem)
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.1, 24, 16), ceramic)
  knob.scale.y = 0.75
  knob.position.y = 0.15
  plunger.add(knob)

  // ring waves
  const waves: THREE.Mesh[] = []
  for (let i = 0; i < 3; i++) {
    const w = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.012, 8, 72), new THREE.MeshBasicMaterial({ color: C.terracotta, transparent: true, opacity: 0 }))
    w.rotation.x = Math.PI / 2
    w.position.y = 0.25
    bell.add(w)
    waves.push(w)
  }

  // ---- phone handset resting on a small ceramic cradle (right) ----
  const phone = new THREE.Group()
  phone.position.set(0.95, -0.21, -0.05)
  phone.rotation.y = -0.35
  float.add(phone)
  const cradle = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.68, 0.16, 48), ceramic)
  cradle.scale.z = 0.62
  cradle.position.y = 0.08
  phone.add(cradle)
  const cradleLine = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.012, 8, 48), sage)
  cradleLine.rotation.x = Math.PI / 2
  cradleLine.scale.y = 0.62
  cradleLine.position.y = 0.14
  phone.add(cradleLine)
  const handset = new THREE.Group()
  handset.position.y = 0.3
  phone.add(handset)
  const gripCurve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(-0.62, 0, 0), new THREE.Vector3(0, 0.2, 0), new THREE.Vector3(0.62, 0, 0))
  const grip = new THREE.Mesh(new THREE.TubeGeometry(gripCurve, 40, 0.085, 16, false), ink)
  handset.add(grip)
  for (const x of [-0.66, 0.66]) {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.17, 0.13, 32), ink)
    cup.position.set(x, -0.05, 0)
    handset.add(cup)
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.02, 32), brass)
    cap.position.set(x, -0.12, 0)
    handset.add(cap)
  }
  // coiled cord trailing off the cradle
  const cordPts: THREE.Vector3[] = []
  for (let i = 0; i <= 120; i++) {
    const t = i / 120
    const a = t * Math.PI * 2 * 7
    cordPts.push(new THREE.Vector3(0.55 + t * 0.75, 0.12 + Math.sin(a) * 0.05 * (1 - t * 0.3), 0.25 + Math.cos(a) * 0.07))
  }
  const cord = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cordPts), 160, 0.018, 6, false), brassDark)
  phone.add(cord)

  // small sage bud vase accent behind
  const vase = new THREE.Mesh(new THREE.SphereGeometry(0.2, 32, 20), sage)
  vase.scale.set(1, 1.25, 1)
  vase.position.set(0.15, 0.02, -0.95)
  float.add(vase)
  const sprig = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.7, 8), brassDark)
  sprig.position.set(0.18, 0.55, -0.95)
  sprig.rotation.z = -0.12
  float.add(sprig)
  const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), sage)
  leaf.scale.set(1.6, 0.5, 0.8)
  leaf.position.set(0.3, 0.78, -0.95)
  leaf.rotation.z = 0.5
  float.add(leaf)

  // interaction
  const pointer = { x: 0, y: 0 }
  const target = { x: 0, y: 0 }
  const onMove = (e: PointerEvent) => {
    const r = host.getBoundingClientRect()
    target.x = ((e.clientX - r.left) / r.width - 0.5) * 2
    target.y = ((e.clientY - r.top) / r.height - 0.5) * 2
  }
  const onLeave = () => { target.x = 0; target.y = 0 }
  window.addEventListener('pointermove', onMove, { passive: true })
  host.addEventListener('pointerleave', onLeave)

  const resize = () => {
    const w = host.clientWidth || 1
    const h = host.clientHeight || 1
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    // keep the desk framed on narrow screens
    const fit = Math.max(1, 1.45 / camera.aspect)
    camera.position.set(0, 2.5 * (1 + (fit - 1) * 0.35), 7.4 * fit)
    camera.lookAt(0, 0.55, 0)
    camera.updateProjectionMatrix()
  }
  const ro = new ResizeObserver(resize)
  ro.observe(host)
  resize()

  let mood: DeskMood = 'idle'
  let ringAt = -10
  let visible = true
  const io = new IntersectionObserver((es) => { visible = es.some((e) => e.isIntersecting) })
  io.observe(host)
  const lost = (e: Event) => { e.preventDefault(); onFail() }
  renderer.domElement.addEventListener('webglcontextlost', lost)

  const clock = new THREE.Clock()
  let raf = 0
  let disposed = false
  const tick = () => {
    if (disposed) return
    raf = requestAnimationFrame(tick)
    if (!visible || document.hidden) return
    const t = clock.getElapsedTime()
    const amp = reduce ? 0 : 1
    // idle float
    float.position.y = Math.sin(t * 0.9) * 0.06 * amp
    float.rotation.z = Math.sin(t * 0.6) * 0.012 * amp
    // pointer parallax
    pointer.x += (target.x - pointer.x) * 0.06
    pointer.y += (target.y - pointer.y) * 0.06
    root.rotation.y = pointer.x * 0.28 + Math.sin(t * 0.25) * 0.05 * amp
    root.rotation.x = pointer.y * 0.1

    // ring
    const rt = t - ringAt
    if (rt >= 0 && rt < 1.4) {
      const decay = Math.exp(-rt * 3.2)
      bell.rotation.z = Math.sin(rt * 42) * 0.07 * decay * amp
      plunger.position.y = 0.72 - Math.max(0, Math.sin(Math.min(rt * 12, Math.PI))) * 0.05
    } else {
      bell.rotation.z = 0
      plunger.position.y = 0.72
    }
    waves.forEach((w, i) => {
      const wt = rt - i * 0.22
      const m = w.material as THREE.MeshBasicMaterial
      if (wt > 0 && wt < 1.2) {
        const k = wt / 1.2
        w.scale.setScalar(1 + k * 1.1)
        m.opacity = (1 - k) * 0.55
      } else m.opacity = 0
    })

    // mood animations
    if (mood === 'listening') {
      const p = 1 + Math.sin(t * 5) * 0.025 * amp
      handset.scale.setScalar(p)
      handset.rotation.z = Math.sin(t * 2.2) * 0.05 * amp
      handset.position.y = 0.36 + Math.sin(t * 3) * 0.02 * amp
    } else if (mood === 'thinking') {
      handset.scale.setScalar(1)
      handset.position.y = 0.34
      handset.rotation.y = t * 0.9 * amp
      handset.rotation.z = 0.04
    } else if (mood === 'speaking') {
      handset.scale.setScalar(1)
      handset.position.y = 0.36 + Math.abs(Math.sin(t * 7)) * 0.035 * amp
      handset.rotation.z = Math.sin(t * 9) * 0.035 * amp
      handset.rotation.y *= 0.9
    } else {
      handset.scale.setScalar(1)
      handset.position.y += (0.3 - handset.position.y) * 0.08
      handset.rotation.z *= 0.9
      handset.rotation.y *= 0.9
    }
    renderer.render(scene, camera)
  }
  tick()

  return {
    setMood(m) { if (m !== mood && m === 'speaking') ringAt = clock.getElapsedTime(); mood = m },
    ring() { ringAt = clock.getElapsedTime() },
    dispose() {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect(); io.disconnect()
      window.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
      scene.traverse((o) => {
        const m = o as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
        for (const mm of mats) { (mm as THREE.MeshBasicMaterial).map?.dispose(); mm.dispose() }
      })
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
