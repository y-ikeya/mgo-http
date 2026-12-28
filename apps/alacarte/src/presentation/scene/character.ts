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
import type { Pose } from '../viewmodel/pose'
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

/**
 * 上半身の骨か。**背骨から上 (首・頭・肩・腕・手)。** 腰 (Hips) と脚は下半身。
 * 骨の名前は Mixamo の mixamorig:〜 (three が「:」を落として mixamorigSpine)
 */
const UPPER_BONE = /mixamorig(Spine|Neck|Head|LeftShoulder|RightShoulder|LeftArm|RightArm|LeftForeArm|RightForeArm|LeftHand|RightHand)/

/** 型の切り替えにかける秒 (mgo の型の繋ぎと同じくらい) */
const FADE = 0.25

/** モデルの正面は +Z。画面のこちら (カメラ) を向かせる */
const MODEL_YAW = 0

export class Character {
  readonly object = new THREE.Group()
  private mixer: THREE.AnimationMixer | null = null
  private clips = new Map<string, THREE.AnimationClip>()
  private lower: THREE.AnimationAction | null = null
  private upper: THREE.AnimationAction | null = null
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
    this.clips = splitClips(gltf.animations, upOfHips(model))
    this.hand = model.getObjectByName('mixamorigRightHand') ?? null
    this.gun = gun.scene.clone(true)
    this.lower = this.upper = null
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
    const upperName = pose.upper ?? pose.lower
    this.lower = this.crossTo(this.lower, `${pose.lower}:lower`, before === null)
    this.upper = this.crossTo(this.upper, `${upperName}:upper`, before === null)
    for (const action of [this.lower, this.upper]) {
      if (action) action.timeScale = pose.paused ? 0 : 1
    }
    this.placeGun(pose)
  }

  update(dt: number): void {
    this.mixer?.update(dt)
  }

  private crossTo(from: THREE.AnimationAction | null, key: string, instant: boolean): THREE.AnimationAction | null {
    const clip = this.clips.get(key)
    if (!clip || !this.mixer) return from
    const to = this.mixer.clipAction(clip)
    if (to === from) return from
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
  }
}

/** 型を上半身用と下半身用に分ける (名前の後ろに :upper / :lower) */
function splitClips(source: readonly THREE.AnimationClip[], up: THREE.Vector3): Map<string, THREE.AnimationClip> {
  const out = new Map<string, THREE.AnimationClip>()
  for (const clip of source) {
    const upper = clip.tracks.filter((t) => UPPER_BONE.test(t.name))
    const lower = clip.tracks.filter((t) => !UPPER_BONE.test(t.name)).map((t) => inPlace(t, up))
    out.set(`${clip.name}:upper`, new THREE.AnimationClip(`${clip.name}:upper`, clip.duration, upper))
    out.set(`${clip.name}:lower`, new THREE.AnimationClip(`${clip.name}:lower`, clip.duration, lower))
  }
  return out
}

/**
 * **その場で流す (in-place)。** 腰 (Hips) の動きのうち、上下だけを残して前後左右を最初のコマに止める。
 *
 * 歩く・走る型は腰ごと前へ進む作り (Mixamo の root motion) なので、そのまま流すと体が画面の外へ
 * 歩いて行き、型の頭でぱっと戻る (2026-12-28 本人「run したら画面外 go してる」)。ゲームでは体の位置は
 * 動きの規則が決めるので、型の移動は使わない。
 *
 * **どの成分が「上」かは骨格による。** 骨格は Blender の向き (Z が上) のまま入っていて、腰の位置は親 (Armature)
 * の空間の数字。三つの数字のどれかを決め打ちにせず、世界の上 (+Y) を親の空間へ移した向き (up) で分ける
 */
function inPlace(track: THREE.KeyframeTrack, up: THREE.Vector3): THREE.KeyframeTrack {
  if (!/Hips\.position$/.test(track.name)) return track
  const values = Float32Array.from(track.values)
  const first = new THREE.Vector3(values[0], values[1], values[2])
  const v = new THREE.Vector3()
  for (let i = 0; i < values.length; i += 3) {
    v.set(values[i]!, values[i + 1]!, values[i + 2]!).sub(first)
    // 最初のコマからのずれのうち、上向きの分だけ残す
    v.copy(up).multiplyScalar(v.dot(up)).add(first)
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
