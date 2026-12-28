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
    const model = gltf.scene.clone(true)
    // clone は骨と皮の結び付きを写さないので、写した骨に結び直す
    rebindSkins(gltf.scene, model)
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
    this.clips = splitClips(gltf.animations)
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
function splitClips(source: readonly THREE.AnimationClip[]): Map<string, THREE.AnimationClip> {
  const out = new Map<string, THREE.AnimationClip>()
  for (const clip of source) {
    const upper = clip.tracks.filter((t) => UPPER_BONE.test(t.name))
    const lower = clip.tracks.filter((t) => !UPPER_BONE.test(t.name))
    out.set(`${clip.name}:upper`, new THREE.AnimationClip(`${clip.name}:upper`, clip.duration, upper))
    out.set(`${clip.name}:lower`, new THREE.AnimationClip(`${clip.name}:lower`, clip.duration, lower))
  }
  return out
}

function rebindSkins(source: THREE.Object3D, copy: THREE.Object3D): void {
  const bones = new Map<string, THREE.Bone>()
  copy.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone)
  })
  const sourceMeshes: THREE.SkinnedMesh[] = []
  source.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) sourceMeshes.push(o as THREE.SkinnedMesh)
  })
  let i = 0
  copy.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh) return
    const original = sourceMeshes[i++]
    if (!original) return
    const skeleton = new THREE.Skeleton(
      original.skeleton.bones.map((b) => bones.get(b.name) ?? b),
      original.skeleton.boneInverses,
    )
    mesh.bind(skeleton, original.bindMatrix)
  })
}
