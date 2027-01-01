/**
 * 体を読んで、viewmodel の答え (Pose) の通りに型を流す。**判断はしない。**
 *
 * mgo の scene/assets.ts (読み込み)・actor/animation.ts (上下に分けて流す)・arms/weapon.ts (銃を右手へ)
 * の要る所だけを写して直した (PORTED.md)。mgo の体は向きの補正や腕の IK を重ねているが、ここには無い —
 * 試写で崩れて見える組み合わせは、Blender で全身の型を作る候補にする
 */
import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { Pose, Shot } from '../viewmodel/pose'
import { M4_HOLDS } from './holds'
import { GRENADE_HOLD } from './grenadeHold.generated'
import { ROOT_MOTION } from './rootMotion.generated'

/** 銃などの共有の素材は根元の /models/... (mgo と同じ道。vite.config.ts) */
const MODELS = '/models/'
/**
 * 体は alacarte の写し (/alacarte/models/...)。**全部の型がその場の型** (tools/in_place.ts で共有の glb から書き出す)。
 * 共有の glb は mgo が前への移動を読むので、移動を消した写しを alacarte に持つ (2026-12-29 本人)
 */
const SKIN_MODELS = `${import.meta.env.BASE_URL}models/`

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
const cache = new Map<string, Promise<GLTF>>()
function load(url: string): Promise<GLTF> {
  let hit = cache.get(url)
  if (!hit) {
    hit = loader.loadAsync(url)
    cache.set(url, hit)
  }
  return hit
}

/** 型の切り替えにかける秒 (mgo の型の繋ぎと同じくらい) */
const FADE = 0.25

const X_AXIS = new THREE.Vector3(1, 0, 0)

/** モデルの正面は +Z。画面のこちら (カメラ) を向かせる */
const MODEL_YAW = 0

export class Character {
  readonly object = new THREE.Group()
  private mixer: THREE.AnimationMixer | null = null
  private clips = new Map<string, THREE.AnimationClip>()
  private action: THREE.AnimationAction | null = null
  /** 撃った跳ね (1 → 0 へ減る強さと、跳ねの大きさ) */
  private recoil: { amount: number; shot: Shot | null } = { amount: 0, shot: null }
  /** 手の中の銃の決まった置き方 (跳ねはこの上に足す) */
  private readonly gunPosition = new THREE.Vector3()
  private readonly gunQuaternion = new THREE.Quaternion()
  private hand: THREE.Object3D | null = null
  private head: THREE.Object3D | null = null
  /** 骨の線 (腰→胸→頭、腿→膝→足)。カメラを体から離すのに使う */
  private limbs: THREE.Object3D[][] = []
  private gun: THREE.Object3D | null = null
  private grenade: THREE.Object3D | null = null
  private pose: Pose | null = null
  private skin = ''
  private model: THREE.Object3D | null = null
  private bodyOpacity = 1
  /** 体を替えた時に呼ぶ (骨の表示を新しい骨格に付け直す) */
  onModel: ((model: THREE.Object3D) => void) | null = null

  /** 体を替える。読み終わるまでは前の体のまま */
  async setSkin(skin: string): Promise<void> {
    if (skin === this.skin) return
    this.skin = skin
    const [gltf, gun, grenade] = await Promise.all([load(`${SKIN_MODELS}${skin}.glb`), load(`${MODELS}m4.glb`), load(`${MODELS}grenade.glb`)])
    if (skin !== this.skin) return
    this.object.clear()
    // 骨と皮の結び付きごと写す (mgo と同じ SkeletonUtils.clone)。素の clone + 自前の結び直しは、
    // WebGL では動くのに WebGPU では皮が最初の姿勢のまま骨に付いて来なかった (2026-12-28)
    const model = cloneSkinned(gltf.scene)
    model.rotation.y = MODEL_YAW
    // 材質は読み込みの控えと共有しているので写す (体ごとに薄くできるように)
    model.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.isMesh) mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone()
    })
    this.object.add(model)
    this.model = model
    this.applyOpacity()
    this.onModel?.(model)
    this.mixer = new THREE.AnimationMixer(model)
    this.mixer.addEventListener('finished', (e) => this.onFinished?.(e.action.getClip().name))
    this.clips = new Map(gltf.animations.map((clip) => [clip.name, clip]))
    this.ledgeDrop = ledgeDropOf(model, this.clips)
    this.hand = model.getObjectByName('mixamorigRightHand') ?? null
    this.head = model.getObjectByName('mixamorigHead') ?? null
    const bone = (n: string) => model.getObjectByName(`mixamorig${n}`) ?? null
    this.limbs = [
      ['Hips', 'Spine2', 'Head'],
      ['LeftUpLeg', 'LeftLeg', 'LeftFoot'],
      ['RightUpLeg', 'RightLeg', 'RightFoot'],
    ].map((chain) => chain.map(bone).filter((b): b is THREE.Object3D => b !== null))
    this.gun = gun.scene.clone(true)
    this.grenade = grenade.scene.clone(true)
    this.action = null
    const pose = this.pose
    this.pose = null
    if (pose) this.setPose(pose)
  }

  /** 体の濃さ (骨を出している間は薄くして、骨を透かす)。銃は薄くしない */
  setBodyOpacity(opacity: number): void {
    this.bodyOpacity = opacity
    this.applyOpacity()
  }

  private applyOpacity(): void {
    this.model?.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        // 元から半透明の材質 (髪など) を覚えておく。濃さを戻した時に不透明へ変えてしまわないように
        material.userData.wasTransparent ??= material.transparent
        material.transparent = this.bodyOpacity < 1 || material.userData.wasTransparent === true
        material.opacity = this.bodyOpacity
        material.depthWrite = this.bodyOpacity >= 1
      }
    })
  }

  /** viewmodel の答えの通りに流す */
  setPose(pose: Pose): void {
    const before = this.pose
    this.pose = pose
    if (!this.mixer) return
    const from = this.action
    this.action = this.crossTo(this.action, pose.clip, before === null, pose.once)
    // 同じ動作の間に型が替わったら、同じ時間から続ける (転がりの途中で伏せて終わるに変わった時)
    if (from && this.action && from !== this.action && pose.act !== null && before?.act === pose.act) this.action.time = from.time
    if (this.action) {
      // 長さが決まっている動作 (リロード) は、型をその長さに伸び縮みさせる
      const speed = pose.length ? this.action.getClip().duration / pose.length : 1
      this.action.timeScale = pose.paused ? 0 : speed
      // 最後のコマで止める (ぶら下がって待つ)。手を掛ける型からそのまま続く時は、もう最後のコマにいる
      if (pose.paused === 'end') this.action.time = this.action.getClip().duration
    }
    this.placeGun(pose)
    this.placeGrenade(pose)
    this.ledgeTarget = pose.onLedge ? -this.ledgeDrop : 0
  }

  /** 体を下げた先 (m)。型の切り替えと同じ時間 (FADE) で寄せる — 一気に下げると、切り替えの途中の立った形が床に沈む */
  private ledgeTarget = 0

  /** 手を掛けている間に体を下げる量 (試写だけの見せ方) (m)。手を掛ける型の 1 コマ目の足の高さから、立って待つ足の高さを引いた分 */
  private ledgeDrop = 0

  /**
   * 1 回だけ流す型 (pose.once) が最後まで流れた時に呼ぶ。最中の動作 (転がる・投げる) の終わりを domain に
   * 知らせるため — 長さは型が決める
   */
  onFinished: ((clip: string) => void) | null = null

  /**
   * 1 回流し終えて止まっている型を、頭から流し直す (転がり終えて、また転がる)。
   * 型を頼み直しただけでは流し直さない — 眠っている間のように、時間が進むたびに同じ型を頼み直すことがあるから
   */
  replay(): void {
    const action = this.action
    if (action && this.pose?.once && !action.isRunning()) action.reset().play()
  }

  /** 1 発撃つ。銃を引いて銃口を上げ、すぐ戻す (型は替えない。viewmodel の SHOT) */
  shoot(shot: Shot): void {
    this.recoil = { amount: 1, shot }
  }

  /** 一時停止。型も銃の跳ねもその場で止める (試写で途中のコマを見るため) */
  frozen = false

  /** 前への移動を控えた型を流している時の、前のコマまでに知らせた移動 (m) */
  private carriedFrom: { action: THREE.AnimationAction; forward: number } | null = null

  /**
   * **このコマで型が前へ進んだ分 (m)。** 転がる・跳び越える型の、消した腰の移動 (rootMotion.generated.ts)。
   * 体を運ぶのは application — ここは型の事実を知らせるだけ (型の終わりを知らせるのと同じ)。控えの無い型は 0
   */
  takeCarried(): number {
    const action = this.action
    const motion = action ? ROOT_MOTION[action.getClip().name] : undefined
    if (!action || !motion) {
      this.carriedFrom = null
      return 0
    }
    const forward = sample(motion.times, motion.forward, action.time)
    const before = this.carriedFrom?.action === action ? this.carriedFrom.forward : 0
    this.carriedFrom = { action, forward }
    return forward - before
  }

  /** 頭の骨の、舞台の上の位置 (読み込む前は null)。カメラが見る点の前後左右に使う */
  headPosition(into: THREE.Vector3): THREE.Vector3 | null {
    return this.head ? this.head.getWorldPosition(into) : null
  }

  /** 骨の線の、舞台の上の区間 (始め・終わり)。腰→胸→頭、腿→膝→足 */
  bodySegments(): [THREE.Vector3, THREE.Vector3][] {
    return this.limbs.flatMap((chain) => {
      const points = chain.map((b) => b.getWorldPosition(new THREE.Vector3()))
      return points.slice(1).map((p, i) => [points[i]!, p] as [THREE.Vector3, THREE.Vector3])
    })
  }

  /** 今流している型の、どこまで進んだか (秒) と長さ */
  get progress(): { time: number; duration: number } | null {
    if (!this.action) return null
    return { time: this.action.time, duration: this.action.getClip().duration }
  }

  update(dt: number): void {
    if (this.frozen) return
    this.mixer?.update(dt)
    this.kickGun(dt)
    if (this.model) {
      const y = this.model.position.y
      const step = (this.ledgeDrop / FADE) * dt
      this.model.position.y = Math.abs(this.ledgeTarget - y) <= step ? this.ledgeTarget : y + Math.sign(this.ledgeTarget - y) * step
    }
  }

  /**
   * 銃の跳ね。銃の向きは素材 (m4.glb) で**銃身が Z、銃口が -Z**。引くのは +Z、銃口を上げるのは X まわりの +
   */
  private kickGun(dt: number): void {
    const { shot } = this.recoil
    if (!this.gun || !shot || this.recoil.amount <= 0) return
    this.recoil.amount = this.recoil.amount < 1e-3 ? 0 : this.recoil.amount * Math.exp(-dt / shot.recover)
    const a = this.recoil.amount
    const back = new THREE.Vector3(0, 0, shot.back * a * this.gun.scale.x).applyQuaternion(this.gunQuaternion)
    this.gun.position.copy(this.gunPosition).add(back)
    this.gun.quaternion.copy(this.gunQuaternion).multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, shot.lift * a))
  }

  /** 型を替える。once なら 1 回流して最後のコマで止める、でなければ繰り返す */
  private crossTo(from: THREE.AnimationAction | null, key: string, instant: boolean, once = false): THREE.AnimationAction | null {
    const clip = this.clips.get(key)
    if (!clip || !this.mixer) return from
    const to = this.mixer.clipAction(clip)
    // 同じ型なら何もしない。1 回流し終えた型を流し直すのは replay (出来事が起きた時だけ。眠っている間の時間では流し直さない)
    if (to === from) return from
    to.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity)
    to.clampWhenFinished = once
    to.reset().play()
    if (from && !instant) from.crossFadeTo(to, FADE, false)
    else from?.stop()
    return to
  }

  /** 手榴弾を右手へ。持ち方は Blender の見本から書き出した 1 つ (grenadeHold.generated.ts) */
  private placeGrenade(pose: Pose): void {
    if (!this.grenade) return
    if (!pose.grenade || !this.hand) {
      this.grenade.removeFromParent()
      return
    }
    this.hand.add(this.grenade)
    this.grenade.position.fromArray(GRENADE_HOLD.position)
    this.grenade.quaternion.fromArray(GRENADE_HOLD.quaternion)
    this.grenade.scale.setScalar(GRENADE_HOLD.scale)
  }

  /** 銃を右手へ。持ち方は mgo の holds (右手の骨の空間) をそのまま使う */
  private placeGun(pose: Pose): void {
    if (!this.gun) return
    if (!pose.hold || !this.hand) {
      this.gun.removeFromParent()
      return
    }
    const hold = M4_HOLDS[pose.hold]
    this.hand.add(this.gun)
    this.gun.position.fromArray(hold.position)
    this.gun.quaternion.fromArray(hold.quaternion)
    this.gun.scale.setScalar(hold.scale)
    this.gunPosition.copy(this.gun.position)
    this.gunQuaternion.copy(this.gun.quaternion)
  }
}

/**
 * 縁の上面の高さ (m)。**手を掛ける型 (hang_drop) の 1 コマ目は縁の上に立つ形**なので、その足の高さから
 * 立って待つ型 (rifle_relaxed_idle) の足の高さを引くと、型の中の縁の上面が床からどれだけ上かになる (soldier で約 1.1m)。
 * 型から測るので、体ごと・型を直した後も数字を書き換えなくてよい
 */
function ledgeDropOf(model: THREE.Object3D, clips: Map<string, THREE.AnimationClip>): number {
  const drop = clips.get('hang_drop')
  const stand = clips.get('rifle_relaxed_idle')
  const foot = model.getObjectByName('mixamorigLeftFoot')
  if (!drop || !stand || !foot) return 0
  const mixer = new THREE.AnimationMixer(model)
  const footAt = (clip: THREE.AnimationClip): number => {
    const action = mixer.clipAction(clip).play()
    mixer.setTime(0)
    model.updateMatrixWorld(true)
    const y = foot.getWorldPosition(new THREE.Vector3()).y
    action.stop()
    return y
  }
  const height = footAt(drop) - footAt(stand)
  mixer.stopAllAction()
  mixer.uncacheRoot(model)
  return Math.max(0, height)
}


/** 時間の並びの値を、t の所で線で結んで読む */
function sample(times: readonly number[], values: readonly number[], t: number): number {
  if (t <= times[0]!) return values[0]!
  for (let i = 1; i < times.length; i++) {
    if (t <= times[i]!) {
      const k = (t - times[i - 1]!) / (times[i]! - times[i - 1]!)
      return values[i - 1]! + (values[i]! - values[i - 1]!) * k
    }
  }
  return values[values.length - 1]!
}
