/**
 * キャラの試写の舞台。**床と明かりとカメラだけ。** 体は Character が置く。
 *
 * 描くのは mgo と同じ WebGPURenderer (使えない端末では WebGL2 に落ちる)。
 * 明かりは viewmodel (lighting.ts) の値の通りに置く。mgo の舞台の明かりは「mgo の舞台」の組で似せている
 */
import * as THREE from 'three'
import { WebGPURenderer } from 'three/webgpu'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Character } from './character'
import { Ruler } from './ruler'
import { Bones } from './bones'
import type { BoneView, Ruler as RulerModel, View } from '../viewmodel/preview'
import { directionOf, type Lighting } from '../viewmodel/lighting'

/** 見る所 (体の腰のあたり) */
const TARGET = new THREE.Vector3(0, 0.85, 0)
/** 正投影で縦に収める高さ (m)。床から 2m の目盛りまで入る */
const ORTHO_HEIGHT = 2.5
/** 正投影のカメラを置く距離 (歪みには効かない。手前で切れないだけ) */
const ORTHO_DISTANCE = 10

/**
 * 正投影の 6 面の、カメラを置く向き (的からの向き) と画面の上。体の正面は +Z。
 * 左右は Blender と同じく見る人から見て — 右面は +X から (+Z を向いた体の左手の側)。
 * 上下から見る時は、画面の上を体の後ろ (-Z) / 前に合わせる
 */
const FACES: Record<Exclude<View, 'perspective'>, { readonly from: THREE.Vector3; readonly up: THREE.Vector3 }> = {
  front: { from: new THREE.Vector3(0, 0, 1), up: new THREE.Vector3(0, 1, 0) },
  back: { from: new THREE.Vector3(0, 0, -1), up: new THREE.Vector3(0, 1, 0) },
  right: { from: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0) },
  left: { from: new THREE.Vector3(-1, 0, 0), up: new THREE.Vector3(0, 1, 0) },
  top: { from: new THREE.Vector3(0, 1, 0), up: new THREE.Vector3(0, 0, -1) },
  bottom: { from: new THREE.Vector3(0, -1, 0), up: new THREE.Vector3(0, 0, 1) },
}

/** 格子の一辺 (m)。四隅 (中心から 2.8m) まで床 (半径 3m) に収まる 4m 四方 */
const GRID_SIZE = 4

export class PreviewStage {
  readonly character = new Character()
  private readonly renderer: WebGPURenderer
  private readonly scene = new THREE.Scene()
  readonly ruler = new Ruler()
  private readonly sky = new THREE.HemisphereLight()
  /** 床。足が埋まっていないか・浮いていないかを見るのに要る。**色は明かりの地面の色** (setLighting) */
  private readonly floor = new THREE.Mesh(
    new THREE.CircleGeometry(3, 48),
    new THREE.MeshStandardMaterial({ color: 0x4a525d, roughness: 0.95 }),
  )
  /**
   * 床の格子。**10cm の細かい目と 1m の目** (目盛りと同じ物差し)。歩幅・跳び越える距離・伏せた体の長さを床で読む
   * (2026-12-29 本人「地面に XY メッシュの四角格子」)。床の色は明かりの組で変わるので、線は黒を薄く透かす
   */
  private readonly grid = new THREE.Group()
  private readonly sun = new THREE.DirectionalLight()
  private readonly rim = new THREE.DirectionalLight()
  readonly bones = new Bones()
  /** 関節をクリックして骨を選んだ (外したら null)。名前と床からの高さ */
  onPick: ((bone: { name: string; height: number } | null) => void) | null = null
  /** 毎コマ、進んだ時間 (秒) を知らせる。一時停止の間は知らせない (domain の時間も止める) */
  onFrame: ((dt: number) => void) | null = null
  private readonly perspective = new THREE.PerspectiveCamera(35, 1, 0.1, 100)
  private readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100)
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = this.perspective
  private controls: OrbitControls
  private view: View = 'perspective'
  private readonly timer = new THREE.Timer()
  private readonly resize: ResizeObserver
  private running = true
  private readonly host: HTMLElement

  constructor(host: HTMLElement) {
    this.host = host
    // ?webgl で WebGL2 に落として描く。ヘッドレスの Chrome は WebGPU の絵を撮れない (試写を撮る時に使う)
    this.renderer = new WebGPURenderer({ antialias: true, forceWebGL: new URLSearchParams(location.search).has('webgl') })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.toneMapping = THREE.NeutralToneMapping
    host.appendChild(this.renderer.domElement)

    this.scene.background = new THREE.Color(0x1d2229)
    // 明かりの値は viewmodel (lighting.ts) が持つ。ここは置くだけ (setLighting)
    this.scene.add(this.sky, this.sun, this.rim)

    this.floor.rotation.x = -Math.PI / 2
    this.scene.add(this.floor)
    for (const [cells, opacity] of [[GRID_SIZE / 0.1, 0.12], [GRID_SIZE / 1, 0.35]] as const) {
      const lines = new THREE.GridHelper(GRID_SIZE, cells, 0x000000, 0x000000)
      const material = lines.material as THREE.LineBasicMaterial
      material.transparent = true
      material.opacity = opacity
      material.depthWrite = false
      this.grid.add(lines)
    }
    // 床と同じ高さだと線がちらつくので 1mm だけ上げる
    this.grid.position.y = 0.001
    this.scene.add(this.grid)
    this.scene.add(this.character.object)
    this.scene.add(this.ruler.object)
    this.scene.add(this.bones.object)
    this.character.onModel = (model) => {
      this.bones.attach(model)
      const name = new URLSearchParams(location.search).get('pick')
      const bone = name ? this.bones.pickByName(name) : null
      // 型が 1 コマ流れてから高さを読む (読み込んだ直後は素の姿勢)
      requestAnimationFrame(() => this.onPick?.(bone ? { name: bone.name, height: this.bones.pickedHeight() ?? 0 } : null))
    }
    this.listenForPicks()

    // 透視: 体の正面 (+Z) の斜め前から、全身が収まる距離で。ドラッグで回せる
    this.perspective.position.set(2.2, 1.6, 4.6)
    this.controls = this.controlsFor(this.perspective, true)

    this.resize = new ResizeObserver(() => this.fit())
    this.resize.observe(host)
    this.fit()
    void this.start()
  }

  /**
   * 見方を替える。**6 面は正投影** (Blender のテンキー 1・3・7 と、その裏) で、回さない (拡大と平行移動だけ)。
   * 替えるたびに決まった位置へ戻す — どこから見ているかが分からなくならないように
   */
  setView(view: View): void {
    if (view === this.view) return
    this.view = view
    this.controls.dispose()
    if (view === 'perspective') {
      this.camera = this.perspective
      this.perspective.position.set(2.2, 1.6, 4.6)
      this.controls = this.controlsFor(this.perspective, true)
    } else {
      this.camera = this.ortho
      const face = FACES[view]
      this.ortho.position.copy(TARGET).addScaledVector(face.from, ORTHO_DISTANCE)
      this.ortho.up.copy(face.up)
      this.ortho.zoom = 1
      this.controls = this.controlsFor(this.ortho, false)
    }
    this.fit()
  }

  /** 明かりを置き直す (viewmodel の Lighting の通りに) */
  setLighting(lighting: Lighting): void {
    this.renderer.toneMappingExposure = lighting.exposure
    // 空の色は背景にもなる
    ;(this.scene.background as THREE.Color).set(lighting.sky.color)
    this.sky.intensity = lighting.sky.intensity
    this.sky.color.set(lighting.sky.color)
    this.sky.groundColor.set(lighting.sky.ground)
    // 地面の色は床の色にもなる (空の色が背景になるのと同じ、2026-12-29 本人「地面の色を変えても床が変わらない」)
    ;(this.floor.material as THREE.MeshStandardMaterial).color.set(lighting.sky.ground)
    // 太陽の色は空と同じ
    const lights = [
      [this.sun, lighting.sun, lighting.sky.color],
      [this.rim, lighting.rim, lighting.rim.color],
    ] as const
    for (const [light, value, color] of lights) {
      light.intensity = value.intensity
      light.color.set(color)
      const d = directionOf(value)
      // 平行光なので、向きだけが効く (距離は何でもよい)
      light.position.set(d.x * 5, d.y * 5, d.z * 5)
    }
  }

  setBones(view: BoneView, bodyOpacity: number): void {
    this.bones.setView(view)
    this.character.setBodyOpacity(bodyOpacity)
    if (view === 'none') this.onPick?.(null)
  }

  /**
   * クリックで関節を選ぶ。**ドラッグ (回す・動かす) は選ばない** — 押してから離すまでに 5px 以上動いたら無視
   */
  private listenForPicks(): void {
    const canvas = this.renderer.domElement
    let down: { x: number; y: number } | null = null
    canvas.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX, y: e.clientY }
    })
    canvas.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return
      const rect = canvas.getBoundingClientRect()
      const pointer = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
      const bone = this.bones.pick(pointer, this.camera)
      this.onPick?.(bone ? { name: bone.name, height: this.bones.pickedHeight() ?? 0 } : null)
    })
  }

  setRuler(model: RulerModel, shown: boolean): void {
    this.ruler.set(model)
    this.showRuler(shown)
  }

  showRuler(shown: boolean): void {
    this.ruler.object.visible = shown
  }

  private controlsFor(camera: THREE.Camera, rotate: boolean): OrbitControls {
    const controls = new OrbitControls(camera, this.renderer.domElement)
    controls.target.copy(TARGET)
    controls.enableDamping = true
    controls.enableRotate = rotate
    controls.minDistance = 1
    controls.maxDistance = 8
    controls.minZoom = 0.5
    controls.maxZoom = 6
    controls.update()
    return controls
  }

  dispose(): void {
    this.running = false
    this.resize.disconnect()
    this.controls.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  private async start(): Promise<void> {
    await this.renderer.init()
    const frame = () => {
      if (!this.running) return
      this.timer.update()
      const dt = Math.min(this.timer.getDelta(), 0.1)
      this.character.update(dt)
      if (!this.character.frozen) this.onFrame?.(dt)
      this.bones.update()
      this.controls.update()
      this.ruler.face(this.camera, this.controls.target)
      this.renderer.render(this.scene, this.camera)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }

  private fit(): void {
    const { clientWidth: w, clientHeight: h } = this.host
    if (w === 0 || h === 0) return
    this.renderer.setSize(w, h, false)
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.perspective.aspect = w / h
    this.perspective.updateProjectionMatrix()
    const half = ORTHO_HEIGHT / 2
    this.ortho.top = half
    this.ortho.bottom = -half
    this.ortho.left = -half * (w / h)
    this.ortho.right = half * (w / h)
    this.ortho.updateProjectionMatrix()
  }
}
