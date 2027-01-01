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
import type { Stance } from '../../domain/player'
import { directionOf, type Lighting } from '../viewmodel/lighting'

/**
 * 透視 (3D) のカメラ。**mgo の試合のカメラと同じ値** (apps/mgo の sim/space/eyepoint.ts・presentation/scene/sense/camera.ts)。
 * 目の高さ (姿勢ごと) から右肩へ shoulder ずらした所を見て、視線の逆へ distance 引く。構えると寄って肩越しになり、画角も狭くなる
 * (2027-01-02 本人「ちゃんと試合の時くらいカメラが寄って欲しい」「かまえてる時はしっかり肩越しになって」)
 */
const HIP_VIEW = { distance: 3.0, shoulder: 0.4, lift: 0, fov: 60 }
const AIM_VIEW = { distance: 1.35, shoulder: 0.4, lift: -0.08, fov: 38 }
/**
 * 伏せて構えた時。**頭のすぐ後ろ・肩の上から。** 伏せた体は頭から足まで 1.4m あり、立ちと同じ 1.35m 引くとカメラが脚の真上に来て、
 * 画面の下が脚とブーツで埋まった (2027-01-02 本人「なおってないって」)。試写で合わせる値
 */
const PRONE_AIM_VIEW = { distance: 0.75, shoulder: 0.3, lift: 0.22, fov: 38 }
/** 目の高さ (m、姿勢ごと)。mgo の domain/player/stance.ts の VIEW_HEIGHT (止まっている時の値) */
const VIEW_HEIGHT: Record<Stance, number> = { stand: 1.52, crouch: 1.04, prone: 0.21, hang: 1.52, ladder: 1.52 }
/** 頭の前後左右を追う速さ (mgo の POSITION_LAMBDA)。走る時の頭の揺れでカメラが揺れないように均す */
const POSITION_LAMBDA = 16
/** 構えの切り替わりの速さ・姿勢の高さの移る速さ (mgo の AIM_LAMBDA・STANCE_LAMBDA) */
const AIM_LAMBDA = 11
const STANCE_LAMBDA = 8
/** マウス 1px で回す角度 (rad)。構えている間は ×0.65 (mgo の SENSITIVITY・AIM_SENSITIVITY_SCALE) */
const LOOK_SCALE = 0.0022
const AIM_LOOK_SCALE = 0.65
/** 見上げ・見下ろしの限り (rad、mgo の MIN_PITCH・MAX_PITCH) */
const MIN_PITCH = -1.1
const MAX_PITCH = 0.81
/**
 * カメラを自分の体 (腰→胸→頭、腿→膝→足の骨の線) から離す距離 (m)。これより近ければ上へ逃がす。伏せて構えて見下ろすと、カメラが背中の
 * 10cm 上まで来て胴が描かれなかった (2027-01-02 本人「上半身非表示になってね？」「なおってないって」)
 */
const BODY_CLEARANCE = 0.45
/** カメラが床へ潜らない下限 (m、mgo の MIN_CAMERA_Y) */
const MIN_CAMERA_Y = 0.4
const damp = (from: number, to: number, lambda: number, dt: number) => to + (from - to) * Math.exp(-lambda * dt)

/** 青空。上は濃い青、地平は薄い青。床より下は地平と同じ色 (床で隠れる) */
function blueSky(): THREE.Texture {
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 256
  const ctx = canvas.getContext('2d')!
  const g = ctx.createLinearGradient(0, 0, 0, 256)
  g.addColorStop(0, '#2f6fc4')
  g.addColorStop(0.42, '#7fb2e6')
  g.addColorStop(0.5, '#cfe3f4')
  g.addColorStop(1, '#cfe3f4')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 2, 256)
  const texture = new THREE.CanvasTexture(canvas)
  texture.mapping = THREE.EquirectangularReflectionMapping
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/** 見る所 (体の腰のあたり。体が動けば一緒に動く) */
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

/**
 * 床の一辺 (m)。**何も無いだだっ広い舞台** — キャラを真ん中に置き、歩き回れる広さ (2027-01-02 本人
 * 「一旦、何もないだだっ広い stage の中心にキャラをおいてよ」)
 */
const FLOOR_SIZE = 200
/** 10cm の細かい目を引く一辺 (m)。足元だけ (床全体に引くと遠くが潰れる)。1m の目は床全体 */
const FINE_GRID_SIZE = 4

export class PreviewStage {
  readonly character = new Character()
  private readonly renderer: WebGPURenderer
  private readonly scene = new THREE.Scene()
  readonly ruler = new Ruler()
  private readonly sky = new THREE.HemisphereLight()
  /** 床。足が埋まっていないか・浮いていないかを見るのに要る。**色は明かりの地面の色** (setLighting) */
  private readonly floor = new THREE.Mesh(
    new THREE.PlaneGeometry(FLOOR_SIZE, FLOOR_SIZE),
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
  private readonly perspective = new THREE.PerspectiveCamera(35, 1, 0.02, FLOOR_SIZE * 2)
  private readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, FLOOR_SIZE * 2)
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = this.perspective
  private controls: OrbitControls
  private view: View = 'perspective'
  /** 体の位置 (床の上)。カメラはこれについて行く */
  private readonly followed = new THREE.Vector3()
  /** 透視のカメラの向き (rad)。yaw 0 は +z、pitch は上が正。初めは体の後ろから前 (+z) を見る */
  private yawAngle = 0
  private pitch = 0
  private aiming = false
  private stance: Stance = 'stand'
  /** 今のカメラの値 (構え・姿勢が変わった時は目標へ均して移る) */
  private rig = { ...HIP_VIEW, height: VIEW_HEIGHT.stand }
  /**
   * カメラが見る点の前後左右。**頭の骨の位置を追う** — 体の原点 (腰) の真上だと、伏せた時に頭より 0.5m 後ろになり、
   * 引いたカメラが脚の真上に来て上半身が映らなかった (2027-01-02 本人「prone してる時から銃口を地面の方に向けてみて？
   * なんかキャラの上半身おかしくない？」)。mgo の伏せの目の高さも頭の高さから決めている
   */
  private readonly eye = new THREE.Vector3()
  private eyeReady = false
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

    // 空は青空のグラデーション (2027-01-02 本人「そらは青空って感じで」)。明かりの空の色とは別 — 明かりは体の見え方、これは背景だけ
    this.scene.background = blueSky()
    // 明かりの値は viewmodel (lighting.ts) が持つ。ここは置くだけ (setLighting)
    this.scene.add(this.sky, this.sun, this.rim)

    this.floor.rotation.x = -Math.PI / 2
    this.scene.add(this.floor)
    for (const [size, cells, opacity] of [[FINE_GRID_SIZE, FINE_GRID_SIZE / 0.1, 0.12], [FLOOR_SIZE, FLOOR_SIZE / 1, 0.35]] as const) {
      const lines = new THREE.GridHelper(size, cells, 0x000000, 0x000000)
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
      this.perspective.position.set(2.2, 1.6, 4.6).add(this.followed)
      this.controls = this.controlsFor(this.perspective, true)
    } else {
      this.camera = this.ortho
      const face = FACES[view]
      this.ortho.position.copy(this.target()).addScaledVector(face.from, ORTHO_DISTANCE)
      this.ortho.up.copy(face.up)
      this.ortho.zoom = 1
      this.controls = this.controlsFor(this.ortho, false)
    }
    this.fit()
  }

  /** 明かりを置き直す (viewmodel の Lighting の通りに) */
  setLighting(lighting: Lighting): void {
    this.renderer.toneMappingExposure = lighting.exposure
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

  /** 見る所。体の腰のあたり (体について動く) */
  private target(): THREE.Vector3 {
    return TARGET.clone().add(this.followed)
  }

  /**
   * 体を舞台の上に置く (application の位置と向きの通りに)。**カメラも同じだけ動かして体について行く** —
   * 回した向き・寄った距離はそのまま
   */
  place(x: number, z: number, facing: number): void {
    const moved = new THREE.Vector3(x, 0, z).sub(this.followed)
    this.character.object.position.set(x, 0, z)
    this.character.object.rotation.y = facing
    if (moved.lengthSq() === 0) return
    this.followed.set(x, 0, z)
    if (this.view !== 'perspective') {
      this.controls.target.add(moved)
      this.ortho.position.add(moved)
    }
  }

  /** マウスで回す (捕まえている間)。横は向き、縦は見上げ・見下ろし。透視の時だけ */
  look(dx: number, dy: number): void {
    if (this.view !== 'perspective') return
    const scale = LOOK_SCALE * (this.aiming ? AIM_LOOK_SCALE : 1)
    this.yawAngle -= dx * scale
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * scale, MIN_PITCH, MAX_PITCH)
  }

  /** 構えているか・姿勢 (カメラの寄り・肩越し・目の高さが変わる) */
  frame(aiming: boolean, stance: Stance): void {
    this.aiming = aiming
    this.stance = stance
  }

  /** カメラの向き (rad、床の上で見ている向き。0 は +z)。スティックの前はこの向き */
  get yaw(): number {
    if (this.view === 'perspective') return this.yawAngle
    const d = this.controls.target.clone().sub(this.camera.position)
    return Math.atan2(d.x, d.z)
  }

  /** 透視のカメラを置く (毎コマ)。目の高さから右肩へずらした所を見て、視線の逆へ引く */
  private placeRig(dt: number): void {
    const want = this.aiming ? (this.stance === 'prone' ? PRONE_AIM_VIEW : AIM_VIEW) : HIP_VIEW
    const r = this.rig
    r.distance = damp(r.distance, want.distance, AIM_LAMBDA, dt)
    r.shoulder = damp(r.shoulder, want.shoulder, AIM_LAMBDA, dt)
    r.lift = damp(r.lift, want.lift, AIM_LAMBDA, dt)
    r.fov = damp(r.fov, want.fov, AIM_LAMBDA, dt)
    r.height = damp(r.height, VIEW_HEIGHT[this.stance], STANCE_LAMBDA, dt)
    const cp = Math.cos(this.pitch)
    const view = new THREE.Vector3(Math.sin(this.yawAngle) * cp, Math.sin(this.pitch), Math.cos(this.yawAngle) * cp)
    // 右は視線の右 (床の上で)
    const right = new THREE.Vector3(-Math.cos(this.yawAngle), 0, Math.sin(this.yawAngle))
    const head = this.character.headPosition(new THREE.Vector3()) ?? this.followed
    if (!this.eyeReady) this.eye.set(head.x, 0, head.z)
    this.eyeReady = this.character.headPosition(new THREE.Vector3()) !== null
    this.eye.x = damp(this.eye.x, head.x, POSITION_LAMBDA, dt)
    this.eye.z = damp(this.eye.z, head.z, POSITION_LAMBDA, dt)
    const pivot = new THREE.Vector3(this.eye.x, this.followed.y + r.height + r.lift, this.eye.z).addScaledVector(right, r.shoulder)
    const camera = pivot.clone().addScaledVector(view, -r.distance)
    camera.y = Math.max(camera.y, this.followed.y + MIN_CAMERA_Y)
    // 骨の線の、カメラの真下に一番近い所から測る (関節の点だけだと、すねの途中の真上を見落とした)
    for (const [a, b] of this.character.bodySegments()) {
      const ab = new THREE.Vector2(b.x - a.x, b.z - a.z)
      const t = ab.lengthSq() > 0 ? THREE.MathUtils.clamp(((camera.x - a.x) * ab.x + (camera.z - a.z) * ab.y) / ab.lengthSq(), 0, 1) : 0
      const p = a.clone().lerp(b, t)
      const across = Math.hypot(camera.x - p.x, camera.z - p.z)
      if (across < BODY_CLEARANCE) camera.y = Math.max(camera.y, p.y + Math.sqrt(BODY_CLEARANCE ** 2 - across ** 2))
    }
    this.perspective.position.copy(camera)
    this.perspective.lookAt(pivot.clone().add(view))
    if (Math.abs(this.perspective.fov - r.fov) > 1e-3) {
      this.perspective.fov = r.fov
      this.perspective.updateProjectionMatrix()
    }
    this.controls.target.copy(pivot)
  }

  /** マウスを捕まえている間は、ドラッグで回さない (クリックは撃つ・構える) */
  set mouseLook(on: boolean) {
    this.controls.enabled = !on
  }

  private controlsFor(camera: THREE.Camera, rotate: boolean): OrbitControls {
    const controls = new OrbitControls(camera, this.renderer.domElement)
    controls.target.copy(this.target())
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
      if (this.view === 'perspective') this.placeRig(dt)
      else this.controls.update()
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
