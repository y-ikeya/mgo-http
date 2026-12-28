/**
 * 骨を描く。**線** (親の関節 → 子の関節) か **armature** (Blender 風の八面体)。関節の玉をクリックすると、
 * その骨を選んだことを知らせる (名前と床からの高さ)。
 *
 * glb には骨の先端 (tail) が無いので、armature の骨は「子の関節を先端」とみなして描く。子が無い骨
 * (指先・頭のてっぺん) は描かない。毎コマ、型で動いた関節の位置に置き直す
 */
import * as THREE from 'three'
import type { BoneView } from '../viewmodel/preview'

const BONE_COLOR = 0x6fd3ff
const PICKED_COLOR = 0xf0c84a
const JOINT_RADIUS = 0.018
/** 八面体の太さ (骨の長さに対する割合)。Blender の既定の見た目に近い値 */
const OCTA_WIDTH = 0.12

interface Link {
  readonly from: THREE.Bone
  readonly to: THREE.Bone
  readonly octa: THREE.Mesh
}

export class Bones {
  readonly object = new THREE.Group()
  private bones: THREE.Bone[] = []
  private links: Link[] = []
  private joints = new Map<THREE.Object3D, THREE.Bone>()
  private lines: THREE.LineSegments | null = null
  private view: BoneView = 'none'
  private picked: THREE.Bone | null = null
  private readonly jointMaterial = new THREE.MeshBasicMaterial({ color: BONE_COLOR, depthTest: false, transparent: true })
  private readonly pickedMaterial = new THREE.MeshBasicMaterial({ color: PICKED_COLOR, depthTest: false, transparent: true })
  private readonly octaMaterial = new THREE.MeshBasicMaterial({ color: BONE_COLOR, wireframe: true, depthTest: false, transparent: true, opacity: 0.9 })

  /** 骨格を付け替える (体を替えた時) */
  attach(model: THREE.Object3D): void {
    this.dispose()
    model.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.bones.push(o as THREE.Bone)
    })
    const jointGeometry = new THREE.SphereGeometry(JOINT_RADIUS, 10, 8)
    const octaGeometry = octahedron()
    for (const bone of this.bones) {
      const joint = new THREE.Mesh(jointGeometry, this.jointMaterial)
      joint.renderOrder = 21
      this.joints.set(joint, bone)
      this.object.add(joint)
      for (const child of bone.children) {
        if (!(child as THREE.Bone).isBone) continue
        const octa = new THREE.Mesh(octaGeometry, this.octaMaterial)
        octa.renderOrder = 20
        this.links.push({ from: bone, to: child as THREE.Bone, octa })
        this.object.add(octa)
      }
    }
    const positions = new Float32Array(this.links.length * 6)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    this.lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: BONE_COLOR, depthTest: false, transparent: true }))
    this.lines.renderOrder = 20
    this.lines.frustumCulled = false
    this.object.add(this.lines)
    this.picked = null
    this.setView(this.view)
  }

  setView(view: BoneView): void {
    this.view = view
    this.object.visible = view !== 'none'
    if (this.lines) this.lines.visible = view === 'lines'
    for (const link of this.links) link.octa.visible = view === 'armature'
  }

  /** 型で動いた関節に置き直す。毎コマ */
  update(): void {
    if (this.view === 'none') return
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    for (const [joint, bone] of this.joints) bone.getWorldPosition(joint.position)
    const positions = this.lines?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined
    this.links.forEach((link, i) => {
      link.from.getWorldPosition(a)
      link.to.getWorldPosition(b)
      positions?.setXYZ(i * 2, a.x, a.y, a.z)
      positions?.setXYZ(i * 2 + 1, b.x, b.y, b.z)
      if (this.view === 'armature') place(link.octa, a, b)
    })
    if (positions) positions.needsUpdate = true
  }

  /** 画面の点 (正規化座標) の下の関節を選ぶ。選べたらその骨、無ければ null */
  pick(pointer: THREE.Vector2, camera: THREE.Camera): THREE.Bone | null {
    if (this.view === 'none') return null
    const ray = new THREE.Raycaster()
    ray.setFromCamera(pointer, camera)
    // 玉は小さいので、少し太い線で当てる (近い玉から)
    ray.params.Points = { threshold: 0.03 }
    const hit = ray.intersectObjects([...this.joints.keys()], false)[0]
    const bone = hit ? (this.joints.get(hit.object) ?? null) : null
    for (const [joint, b] of this.joints) (joint as THREE.Mesh).material = b === bone ? this.pickedMaterial : this.jointMaterial
    this.picked = bone
    return bone
  }

  /** 名前で選ぶ (?pick=Head。撮る時や、人に渡す時) */
  pickByName(name: string): THREE.Bone | null {
    const bone = this.bones.find((b) => b.name === name || b.name === `mixamorig${name}`) ?? null
    for (const [joint, b] of this.joints) (joint as THREE.Mesh).material = b === bone ? this.pickedMaterial : this.jointMaterial
    this.picked = bone
    return bone
  }

  /** 選んでいる骨の今の床からの高さ (型で動くので毎回訊く) */
  pickedHeight(): number | null {
    return this.picked ? this.picked.getWorldPosition(new THREE.Vector3()).y : null
  }

  get pickedBone(): THREE.Bone | null {
    return this.picked
  }

  dispose(): void {
    for (const child of [...this.object.children]) {
      const mesh = child as THREE.Mesh
      mesh.geometry?.dispose()
      this.object.remove(child)
    }
    this.bones = []
    this.links = []
    this.joints.clear()
    this.lines = null
  }
}

/** 根元が原点、先端が +Y の 1 にある八面体 (Blender の骨の形。根元から 1 割の所が一番太い) */
function octahedron(): THREE.BufferGeometry {
  const w = OCTA_WIDTH
  const v = [
    [0, 0, 0], [w, 0.1, w], [-w, 0.1, w], [-w, 0.1, -w], [w, 0.1, -w], [0, 1, 0],
  ]
  const faces = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1], [5, 2, 1], [5, 3, 2], [5, 4, 3], [5, 1, 4]]
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(faces.flat().flatMap((i) => v[i]!), 3))
  return geometry
}

const UP = new THREE.Vector3(0, 1, 0)
const direction = new THREE.Vector3()

/** 八面体を a (根元) から b (先端) へ */
function place(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
  direction.subVectors(b, a)
  const length = direction.length()
  mesh.position.copy(a)
  mesh.quaternion.setFromUnitVectors(UP, length > 1e-6 ? direction.divideScalar(length) : UP)
  mesh.scale.setScalar(Math.max(length, 1e-4))
}
