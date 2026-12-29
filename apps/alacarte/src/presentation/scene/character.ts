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

/** 素材は根元の /models/... (mgo と同じ道。vite.config.ts) */
const MODELS = '/models/'

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
const cache = new Map<string, Promise<GLTF>>()
function load(name: string): Promise<GLTF> {
  let hit = cache.get(name)
  if (!hit) {
    hit = loader.loadAsync(`${MODELS}${name}.glb`)
    cache.set(name, hit)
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
  private gun: THREE.Object3D | null = null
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
    const [gltf, gun] = await Promise.all([load(skin), load('m4')])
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
    this.clips = inPlaceClips(gltf.animations, upOfHips(model))
    this.ledgeDrop = ledgeDropOf(model, this.clips)
    this.hand = model.getObjectByName('mixamorigRightHand') ?? null
    this.gun = gun.scene.clone(true)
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
    this.action = this.crossTo(this.action, pose.clip, before === null, pose.once)
    if (this.action) {
      // 長さが決まっている動作 (リロード) は、型をその長さに伸び縮みさせる
      const speed = pose.length ? this.action.getClip().duration / pose.length : 1
      this.action.timeScale = pose.paused ? 0 : speed
      // 最後のコマで止める (ぶら下がって待つ)。手を掛ける型からそのまま続く時は、もう最後のコマにいる
      if (pose.paused === 'end') this.action.time = this.action.getClip().duration
    }
    this.placeGun(pose)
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

  /** 1 発撃つ。銃を引いて銃口を上げ、すぐ戻す (型は替えない。viewmodel の SHOT) */
  shoot(shot: Shot): void {
    this.recoil = { amount: 1, shot }
  }

  /** 一時停止。型も銃の跳ねもその場で止める (試写で途中のコマを見るため) */
  frozen = false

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
    if (to === from) {
      // 1 回流し終えた型をもう一度 (転がり終えて、また転がる)
      if (once && !to.isRunning()) to.reset().play()
      return from
    }
    to.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity)
    to.clampWhenFinished = once
    to.reset().play()
    if (from && !instant) from.crossFadeTo(to, FADE, false)
    else from?.stop()
    return to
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

/** 型を全部その場で流す形にする (inPlace) */
function inPlaceClips(source: readonly THREE.AnimationClip[], up: THREE.Vector3): Map<string, THREE.AnimationClip> {
  const out = new Map<string, THREE.AnimationClip>()
  const base = hipsAt(source.find((c) => c.name === REST_CLIP))
  for (const clip of source) {
    out.set(clip.name, new THREE.AnimationClip(clip.name, clip.duration, clip.tracks.map((t) => inPlace(t, up, base))))
  }
  return out
}

/**
 * 前後左右をそろえる先の型。**どの型も、立って待つ型の 1 コマ目の腰の前後左右に止める** (mgo の stripRootMotion と同じ、
 * idle の先頭にそろえる)。型ごとの 1 コマ目に止めると、1 コマ目が原点から離れている型 (跳び越える vault は 1.55m 前、
 * 乗り越える vault_up は 1.13m 前) で、押した瞬間に体が前へ跳んでいた (2026-12-29 本人「その場になってない」)
 */
const REST_CLIP = 'rifle_relaxed_idle'

function hipsAt(clip: THREE.AnimationClip | undefined): THREE.Vector3 | null {
  const track = clip?.tracks.find((t) => /Hips\.position$/.test(t.name))
  return track ? new THREE.Vector3(track.values[0], track.values[1], track.values[2]) : null
}

/**
 * **その場で流す (in-place)。** 腰 (Hips) の動きのうち、上下だけを残して前後左右を止める (止める所は REST_CLIP の腰)。
 *
 * 歩く・走る型は腰ごと前へ進む作り (Mixamo の root motion) なので、そのまま流すと体が画面の外へ
 * 歩いて行き、型の頭でぱっと戻る (2026-12-28 本人「run したら画面外 go してる」)。ゲームでは体の位置は
 * 動きの規則が決めるので、型の移動は使わない。
 *
 * **どの成分が「上」かは骨格による。** 骨格は Blender の向き (Z が上) のまま入っていて、腰の位置は親 (Armature)
 * の空間の数字。三つの数字のどれかを決め打ちにせず、世界の上 (+Y) を親の空間へ移した向き (up) で分ける
 */
function inPlace(track: THREE.KeyframeTrack, up: THREE.Vector3, base: THREE.Vector3 | null): THREE.KeyframeTrack {
  if (!/Hips\.position$/.test(track.name)) return track
  const values = Float32Array.from(track.values)
  const first = new THREE.Vector3(values[0], values[1], values[2])
  // 1 コマ目の前後左右を、そろえる先 (立って待つ型の腰) へ移す。上下は型の 1 コマ目のまま
  const anchor = base ? base.clone().addScaledVector(up, first.dot(up) - base.dot(up)) : first
  const v = new THREE.Vector3()
  for (let i = 0; i < values.length; i += 3) {
    v.set(values[i]!, values[i + 1]!, values[i + 2]!).sub(first)
    // 最初のコマからのずれのうち、上向きの分だけ残す。**内積を先に取る** — v.copy(up).multiplyScalar(v.dot(up)) と
    // 1 行で書くと、copy が先に v を up で上書きして内積が常に 1 になり、上下の動きまで消えていた (2026-12-29、
    // ローリングが宙で回っていた)
    const height = v.dot(up)
    v.copy(up).multiplyScalar(height).add(anchor)
    values[i] = v.x
    values[i + 1] = v.y
    values[i + 2] = v.z
  }
  return new THREE.VectorKeyframeTrack(track.name, Array.from(track.times), Array.from(values))
}

/** 世界の上 (+Y) を、腰の親 (Armature) の空間の向きにする */
function upOfHips(model: THREE.Object3D): THREE.Vector3 {
  const hips = model.getObjectByName('mixamorigHips')
  const up = new THREE.Vector3(0, 1, 0)
  if (!hips?.parent) return up
  model.updateWorldMatrix(true, true)
  const rotation = new THREE.Quaternion()
  hips.parent.matrixWorld.decompose(new THREE.Vector3(), rotation, new THREE.Vector3())
  return up.applyQuaternion(rotation.invert()).normalize()
}
