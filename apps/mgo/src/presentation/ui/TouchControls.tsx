import { createSignal, onCleanup, Show } from 'solid-js'
import type { Input } from '../../infra/input'

/** 操作板が触る入力の口 (Game.touch が渡す) */
export type TouchInput = Pick<Input, 'touchMove' | 'touchLook' | 'touchFire' | 'touchAim' | 'touchKey'>
import { t } from '../../i18n'
import './TouchControls.css'

/**
 * **スマホの操作板** (2026-12-28 本人「このミニゲームはスマホで遊べるくらいにしたい」)。画面に重ねる。
 *
 *     左半分   触った所に移動のスティックが出る。倒し具合がそのまま速さ
 *     右半分   なぞると視点が回る
 *     右下     撃つ (押している間)・構える (押すたびに切り替え)・しゃがむ・装填
 *
 * 書き込む先は入力 (infra/input) の指の口だけ。しゃがみ・装填はキーを押したのと同じに扱うので、
 * 短押し・長押しの決まりはキーボードと同じ。使える動作は移動・視点・撃つ・構える・しゃがむ・装填に絞る
 * (CQC・ダンボール・持ち替え・投げ物は出さない)
 */
export default function TouchControls(props: { touch: TouchInput }) {
  /** スティックの半径 (画素)。ここまで倒すと最高速 */
  const STICK_RADIUS = 56
  const [stick, setStick] = createSignal<{ ox: number; oy: number; x: number; y: number } | null>(null)
  const [aiming, setAiming] = createSignal(false)
  let stickId: number | null = null
  let lookId: number | null = null
  let lookLast = { x: 0, y: 0 }

  const onStickDown = (e: PointerEvent) => {
    if (stickId !== null) return
    stickId = e.pointerId
    capture(e)
    setStick({ ox: e.clientX, oy: e.clientY, x: e.clientX, y: e.clientY })
  }
  const onStickMove = (e: PointerEvent) => {
    const s = stick()
    if (e.pointerId !== stickId || !s) return
    let dx = e.clientX - s.ox
    let dy = e.clientY - s.oy
    const len = Math.hypot(dx, dy)
    if (len > STICK_RADIUS) {
      dx = (dx / len) * STICK_RADIUS
      dy = (dy / len) * STICK_RADIUS
    }
    setStick({ ...s, x: s.ox + dx, y: s.oy + dy })
    // 画面の下が手前 (moveAxis の z が +)
    props.touch.touchMove(dx / STICK_RADIUS, dy / STICK_RADIUS)
  }
  const onStickUp = (e: PointerEvent) => {
    if (e.pointerId !== stickId) return
    stickId = null
    setStick(null)
    props.touch.touchMove(0, 0)
  }

  const onLookDown = (e: PointerEvent) => {
    if (lookId !== null) return
    lookId = e.pointerId
    capture(e)
    lookLast = { x: e.clientX, y: e.clientY }
  }
  const onLookMove = (e: PointerEvent) => {
    if (e.pointerId !== lookId) return
    props.touch.touchLook(e.clientX - lookLast.x, e.clientY - lookLast.y)
    lookLast = { x: e.clientX, y: e.clientY }
  }
  const onLookUp = (e: PointerEvent) => {
    if (e.pointerId === lookId) lookId = null
  }

  /** 指を掴む (板の外へ滑っても離すまで追う)。掴めなくても動きは読めるので、失敗は捨てる */
  const capture = (e: PointerEvent) => {
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    } catch {
      // 掴めない指 (試写の作り物など)。追えないだけで、押した・動かしたは届く
    }
  }

  /** 押している間だけ効く釦 (撃つ・しゃがむ・装填) */
  const hold = (down: (on: boolean) => void) => ({
    onPointerDown: (e: PointerEvent) => {
      capture(e)
      down(true)
    },
    onPointerUp: () => down(false),
    onPointerCancel: () => down(false),
  })

  // 板を外す時に押しっぱなしを残さない
  onCleanup(() => {
    props.touch.touchMove(0, 0)
    props.touch.touchFire(false)
    props.touch.touchAim(false)
    props.touch.touchKey('Space', false)
    props.touch.touchKey('KeyR', false)
  })

  return (
    <div
      class="touch"
      // 指で触った後にブラウザが真似て出すマウスの押下 (視点の掴みを頼みに行く) と、拡大・スクロールを止める
      onTouchStart={(e) => e.preventDefault()}
    >
      <div class="touch-stick-area" onPointerDown={onStickDown} onPointerMove={onStickMove} onPointerUp={onStickUp} onPointerCancel={onStickUp}>
        <Show when={stick()}>
          {(s) => (
            <>
              <div class="touch-stick-base" style={{ left: `${s().ox}px`, top: `${s().oy}px` }} />
              <div class="touch-stick-knob" style={{ left: `${s().x}px`, top: `${s().y}px` }} />
            </>
          )}
        </Show>
      </div>
      <div class="touch-look-area" onPointerDown={onLookDown} onPointerMove={onLookMove} onPointerUp={onLookUp} onPointerCancel={onLookUp} />
      {/* 縦向きなら横にしてもらう (CSS の orientation で出し分け) */}
      <div class="touch-rotate">{t('touch.rotate')}</div>
      <div class="touch-buttons">
        <button class="touch-btn touch-reload" {...hold((on) => props.touch.touchKey('KeyR', on))}>
          RELOAD
        </button>
        <button class="touch-btn touch-crouch" {...hold((on) => props.touch.touchKey('Space', on))}>
          CROUCH
        </button>
        <button
          class={{ 'touch-btn': true, 'touch-aim': true, 'touch-on': aiming() }}
          onPointerDown={() => {
            const next = !aiming()
            setAiming(next)
            props.touch.touchAim(next)
          }}
        >
          AIM
        </button>
        <button class="touch-btn touch-fire" {...hold((on) => props.touch.touchFire(on))}>
          FIRE
        </button>
      </div>
    </div>
  )
}
