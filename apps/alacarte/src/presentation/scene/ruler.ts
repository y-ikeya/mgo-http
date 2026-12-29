/**
 * 背丈の目盛り。viewmodel の Ruler (目盛りの高さ・数字・判定の頭の線) を描くだけ。
 *
 * 体の左に立てた物差しと、体をまたぐ横線。**いつもカメラの方を向く** (Y 軸まわりだけ回す) ので、
 * 正面からでも側面からでも、体と同じ平面で比べられる
 */
import * as THREE from 'three'
import type { Ruler as RulerModel } from '../viewmodel/preview'

/** 物差しを立てる所 (体の中心から左へ) と、横線の幅 */
const POLE_X = -0.75
const LINE_HALF = 0.75
const TICK_SHORT = 0.05
const TICK_LONG = 0.12

const TICK_COLOR = 0x9fb0c3
const HEAD_COLOR = 0xf0c84a

export class Ruler {
  readonly object = new THREE.Group()
  private readonly ticks = new THREE.Group()
  private readonly head = new THREE.Group()

  constructor() {
    this.object.add(this.ticks, this.head)
  }

  set(model: RulerModel): void {
    clear(this.ticks)
    clear(this.head)
    const points: THREE.Vector3[] = [new THREE.Vector3(POLE_X, 0, 0), new THREE.Vector3(POLE_X, model.ticks.at(-1)?.height ?? 2, 0)]
    for (const tick of model.ticks) {
      const length = tick.label ? TICK_LONG : TICK_SHORT
      points.push(new THREE.Vector3(POLE_X, tick.height, 0), new THREE.Vector3(POLE_X + length, tick.height, 0))
      if (tick.label) {
        // 50cm ごとに体をまたぐ薄い横線
        this.ticks.add(line([new THREE.Vector3(POLE_X, tick.height, 0), new THREE.Vector3(LINE_HALF, tick.height, 0)], TICK_COLOR, 0.25))
        this.ticks.add(label(tick.label, POLE_X - 0.05, tick.height, TICK_COLOR, 'right'))
      }
    }
    this.ticks.add(line(points, TICK_COLOR, 0.9, true))
    const y = model.head.height
    this.head.add(line([new THREE.Vector3(POLE_X, y, 0), new THREE.Vector3(LINE_HALF, y, 0)], HEAD_COLOR, 0.95))
    // 札は線の少し上に (線と重なると読めない)
    this.head.add(label(model.head.label, LINE_HALF - 0.02, y + 0.045, HEAD_COLOR, 'right'))
  }

  /** カメラの方へ向ける (Y 軸まわりだけ) */
  face(camera: THREE.Camera, target: THREE.Vector3): void {
    this.object.rotation.y = Math.atan2(camera.position.x - target.x, camera.position.z - target.z)
  }
}

function line(points: THREE.Vector3[], color: number, opacity: number, segments = false): THREE.Object3D {
  const geometry = new THREE.BufferGeometry().setFromPoints(points)
  const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false })
  const object = segments ? new THREE.LineSegments(geometry, material) : new THREE.Line(geometry, material)
  // 体より手前に描く (体に隠れると比べられない)
  object.renderOrder = 10
  return object
}

/** 数字の札。文字は画面の大きさに関わらず読める高さ (世界で 6cm) */
function label(text: string, x: number, y: number, color: number, align: 'left' | 'right'): THREE.Sprite {
  const scale = 4
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')!
  const font = `${16 * scale}px ui-monospace, Menlo, "Hiragino Sans", "Noto Sans JP", sans-serif`
  context.font = font
  canvas.width = Math.ceil(context.measureText(text).width) + 8 * scale
  canvas.height = 24 * scale
  context.font = font
  context.textBaseline = 'middle'
  // 暗い縁取り。明るい背景 (明かりの「mgo の舞台」) でも読めるように
  context.lineWidth = 4 * scale
  context.lineJoin = 'round'
  context.strokeStyle = 'rgba(10, 12, 16, 0.85)'
  context.strokeText(text, 4 * scale, canvas.height / 2)
  context.fillStyle = `#${color.toString(16).padStart(6, '0')}`
  context.fillText(text, 4 * scale, canvas.height / 2)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }))
  const height = 0.06
  const width = (height * canvas.width) / canvas.height
  sprite.scale.set(width, height, 1)
  sprite.center.set(align === 'right' ? 1 : 0, 0.5)
  sprite.position.set(x, y, 0)
  sprite.renderOrder = 11
  return sprite
}

function clear(group: THREE.Group): void {
  for (const child of [...group.children]) {
    child.traverse((o) => {
      const mesh = o as THREE.Mesh
      // Sprite の形は three の中で全部の Sprite が共有している。捨てると残りの札が「捨てた形」を描こうとして
      // WebGPU が止まる (Buffer used in submit while destroyed、2026-12-28)。札は材質と絵だけ捨てる
      if (!(o as THREE.Sprite).isSprite) mesh.geometry?.dispose()
      const material = mesh.material as THREE.Material | undefined
      if (material && 'map' in material) (material.map as THREE.Texture | null)?.dispose()
      material?.dispose()
    })
    group.remove(child)
  }
}
