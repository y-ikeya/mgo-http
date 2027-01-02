/**
 * キーマウを読む。**どのキーがどのボタンかだけ** — 押した長さで何を頼むかは application (input.ts) が決める。
 * 割り当ては mgo と同じ (apps/mgo の infra/input): WASD 動く・Ctrl 歩く・右クリック/Shift 構え・左クリック 撃つ・
 * Space 姿勢 (転がる)・F 跳び越える・R リロード・Q 武器・E 支援。
 *
 * 左の画面をクリックするとマウスを捕まえる (pointer lock)。捕まえている間はマウスでカメラを回し、クリックは撃つ・構える。
 * Esc で離す
 */
import type { Buttons } from '../../application/input'

const MOUSE_LEFT = 0
const MOUSE_RIGHT = 2
/** マウス 1px で回す角度 (rad、mgo の SENSITIVITY)。構えている間に減らすのは application (camera.ts) */
const LOOK_SCALE = 0.0022

export class KeyMouse {
  private readonly keys = new Set<string>()
  private readonly mouse = new Set<number>()
  private lookX = 0
  private lookY = 0
  private readonly target: HTMLElement
  private readonly off: (() => void)[] = []

  constructor(target: HTMLElement) {
    this.target = target
    const on = <K extends keyof WindowEventMap>(el: Window | HTMLElement, type: K, fn: (e: WindowEventMap[K]) => void) => {
      el.addEventListener(type, fn as EventListener)
      this.off.push(() => el.removeEventListener(type, fn as EventListener))
    }
    on(window, 'keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return
      this.keys.add(e.code)
      // Space で画面が送られる・Tab で欄が移るのを止める
      if (this.locked || e.code === 'Space') e.preventDefault()
    })
    on(window, 'keyup', (e) => this.keys.delete(e.code))
    // 窓を離れたら全部離したことにする (押したまま離れると押しっぱなしになる)
    on(window, 'blur', () => {
      this.keys.clear()
      this.mouse.clear()
    })
    on(target, 'mousedown', (e) => {
      if (!this.locked) {
        void target.requestPointerLock()
        return
      }
      this.mouse.add(e.button)
    })
    on(window, 'mouseup', (e) => this.mouse.delete(e.button))
    on(target, 'contextmenu', (e) => e.preventDefault())
    on(window, 'mousemove', (e) => {
      if (!this.locked) return
      this.lookX += e.movementX
      this.lookY += e.movementY
    })
    const lockChange = () => {
      if (!this.locked) this.mouse.clear()
    }
    document.addEventListener('pointerlockchange', lockChange)
    this.off.push(() => document.removeEventListener('pointerlockchange', lockChange))
  }

  /** マウスを捕まえているか (捕まえている間は、マウスでカメラを回す) */
  get locked(): boolean {
    return document.pointerLockElement === this.target
  }

  private down(...codes: string[]): boolean {
    return codes.some((c) => this.keys.has(c))
  }

  /** 今押しているボタン */
  buttons(): Buttons {
    const x = (this.down('KeyD', 'ArrowRight') ? 1 : 0) - (this.down('KeyA', 'ArrowLeft') ? 1 : 0)
    const z = (this.down('KeyW', 'ArrowUp') ? 1 : 0) - (this.down('KeyS', 'ArrowDown') ? 1 : 0)
    const length = Math.hypot(x, z) || 1
    return {
      move: { x: x / length, z: z / length },
      walk: this.down('ControlLeft', 'ControlRight'),
      aim: this.mouse.has(MOUSE_RIGHT) || this.down('ShiftLeft', 'ShiftRight'),
      fire: this.mouse.has(MOUSE_LEFT),
      stance: this.down('Space'),
      vault: this.down('KeyF'),
      grab: this.down('KeyG'),
      reload: this.down('KeyR'),
      weapon: this.down('KeyQ'),
      support: this.down('KeyE'),
    }
  }

  /** 前に聞いてから回した量 (rad)。右へ動かすと yaw が減り、下へ動かすと pitch が減る (見下ろす)。聞いたら 0 に戻す */
  takeLook(): { yaw: number; pitch: number } {
    const look = { yaw: -this.lookX * LOOK_SCALE, pitch: -this.lookY * LOOK_SCALE }
    this.lookX = 0
    this.lookY = 0
    return look
  }

  dispose(): void {
    for (const off of this.off) off()
    if (this.locked) document.exitPointerLock()
  }
}
