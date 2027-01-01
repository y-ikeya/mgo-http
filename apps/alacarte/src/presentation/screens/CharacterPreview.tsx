/**
 * キャラの試写。**右で状態を選ぶと、左の体がその通りに動く。**
 *
 * 作った domain (体の状態の決まり) を目で確かめる画面。押せるか・何を流すかは viewmodel が答え、
 * ここはそれを並べるだけ
 */
import { For, createEffect, createSignal, onCleanup, onSettled, untrack } from 'solid-js'
import { aboveLeft, handle, start as startControl, type Command, type Control } from '../../application/control'
import { logLineOf, logged, stateLineOf, type LogLine } from '../viewmodel/log'
import { SHOT, poseOf } from '../viewmodel/pose'
import { SKINS, abovesOf, belowsOf, boneLabel, bonesOf, previewOf, rulerOf, rulerShown, startFrom, viewsOf, type Above, type Below, type BoneView, type Choice, type Motion, type Skin, type View } from '../viewmodel/preview'
import { PreviewStage } from '../scene/previewStage'
import ViewCube from './ViewCube'
import LightingPanel from './LightingPanel'
import { lightingFrom, lightingQuery, type Lighting } from '../viewmodel/lighting'
import './CharacterPreview.css'

export default function CharacterPreview() {
  const start = startFrom(new URLSearchParams(location.search))
  /** 操作の状態 (体・構えのボタン・ローリングの繰り返し)。変えるのは application の handle だけ */
  // **最新は手元の変数に持つ。** Solid 2 は書き込みを後でまとめて反映するので、同じ瞬間に 2 つ押すと
  // 2 つ目が signal から古い状態を読む (構えない → M4 → ローリング が、構えたまま転がれずに終わった、2026-12-29)
  let current: Control = startControl(start.player)
  const [control, setControl] = createSignal<Control>(current)
  const player = () => control().player
  const [skin, setSkin] = createSignal<Skin>(start.skin)
  const [view, setView] = createSignal<View>(start.view)
  const [boneView, setBoneView] = createSignal<BoneView>(start.bones)
  const [picked, setPicked] = createSignal<string | null>(null)
  /** 縁から足の下の床までの高さ (試写には縁が無いので選ぶ)。ぶら下がる時に渡す */
  const [below, setBelow] = createSignal<Below>(1)
  const [above, setAbove] = createSignal<Above>(3)
  const [toast, setToast] = createSignal<string | null>(null)
  const [lighting, setLighting] = createSignal<Lighting>(lightingFrom(new URLSearchParams(location.search)))
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  const model = () => previewOf(player())
  let host!: HTMLDivElement
  let stage: PreviewStage | null = null
  let replayPending = false

  onSettled(() => {
    stage = new PreviewStage(host)
    // 手元の開発の時だけ、コンソールから中を覗けるように
    if (import.meta.env.DEV) (window as unknown as { stage: PreviewStage }).stage = stage
    stage.character.setPose(poseOf(player()))
    stage.setRuler(rulerOf(player()), rulerShown(view()))
    stage.setView(view())
    stage.setLighting(lighting())
    stage.onPick = (bone) => setPicked(bone ? boneLabel(bone.name, bone.height) : null)
    stage.setBones(boneView(), bonesOf(boneView()).bodyOpacity)
    void stage.character.setSkin(skin())
  })
  onCleanup(() => stage?.dispose())

  createEffect(player, (next) => {
    stage?.character.setPose(poseOf(next))
    // 出来事が起きた後なら、1 回流し終えた型を流し直す (同じ型のまま、また転がった時)
    if (replayPending) stage?.character.replay()
    replayPending = false
    // 物差しを見せるかは view の effect が受け持つ。ここでは今の値を読むだけ (追わない)
    stage?.setRuler(rulerOf(next), rulerShown(untrack(view)))
  })
  // 型が素材に無い状態になったら知らせる (少しして消える)
  createEffect(
    () => model().missing,
    (missing) => {
      clearTimeout(toastTimer)
      setToast(missing)
      if (missing) toastTimer = setTimeout(() => setToast(null), 6000)
    },
  )
  onCleanup(() => clearTimeout(toastTimer))

  /** 一時停止。止めた時に、型のどこで止まったかを出す */
  const [frozen, setFrozen] = createSignal(false)
  const [progress, setProgress] = createSignal('')
  createEffect(frozen, (next) => {
    if (!stage) return
    stage.character.frozen = next
    const p = stage.character.progress
    setProgress(p ? `${p.time.toFixed(2)} / ${p.duration.toFixed(2)} 秒` : '')
  })

  /**
   * 記録 (console)。押した操作が、どの層の、どの決まりで、した・変えた・断ったか。**ボタンは押せない時も押せる** —
   * 押せない見た目 (薄い) のまま押して、断られることを記録で確かめる (2026-12-29 本人)
   */
  const LOG_MAX = 40
  let logId = 0
  const [log, setLog] = createSignal<{ id: number; time: string; line: LogLine }[]>([])

  /** ボタンを application に渡す。撃った時は銃を跳ねさせる (見た目) */
  const send = (cmd: Command) => {
    const result = handle(current, cmd)
    // 出来事が起きたら、次に体を描く時に止まっている型を流し直す (流し直すかは型の側が決める)。
    // 体を描く effect より先に立てる。消すのは effect だけ (出来事の無い送信で消さない)
    if (result.events.length > 0) replayPending = true
    current = result.control
    setControl(current)
    // 時間・型の終わりで何も起きなければ記録しない (毎コマ・型ごとに来る。log.ts の logged)
    if (logged(result.entry)) {
      const time = new Date().toLocaleTimeString('ja-JP', { hour12: false })
      setLog((lines) => [{ id: ++logId, time, line: logLineOf(result.entry) }, ...lines].slice(0, LOG_MAX))
    }
    if (result.events.includes('shot')) stage?.character.shoot(SHOT)
  }
  /**
   * 型の終わりと時間を、**そのまま** application に渡す。画面は何も判断しない — どの動作が型の終わりで終わり、
   * どれが時間で進むか (リロード) は domain と application が決める (2026-12-29 本人「presentation はただ表示するだけ」)
   */
  onSettled(() => {
    if (stage) stage.character.onFinished = () => send({ type: 'actDone' })
    if (stage) stage.onFrame = (dt) => send({ type: 'tick', dt })
  })

  createEffect(view, (next) => {
    stage?.setView(next)
    stage?.showRuler(rulerShown(next))
  })
  // 明かりを変えたら URL にも書く (同じ明かりを人に渡せるように)
  createEffect(lighting, (next) => {
    stage?.setLighting(next)
    const query = new URLSearchParams(location.search)
    query.set('light', lightingQuery(next))
    history.replaceState(null, '', `${location.pathname}?${query}`)
  })
  createEffect(boneView, (next) => stage?.setBones(next, bonesOf(next).bodyOpacity))
  createEffect(skin, (next) => void stage?.character.setSkin(next))

  /**
   * ボタンの段。**選択肢は読む関数で受け、ボタンは id で見分けて使い回す** — 体の状態は毎コマ変わることがある
   * (ぶら下がりのグリップの残り)。作り直すと、押してから離すまでの間にボタンが差し替わってクリックにならない
   */
  /**
   * press を渡したボタンは、押した時と離した時を別々に送る (ローリング。押していた長さで終わり方が変わる)。
   * 押した長さを測って分けるのは application — 画面は押した・離したを渡すだけ
   */
  const row = <T,>(title: string, choices: () => readonly Choice<T>[], pick: (id: T) => void, press?: { readonly id: T; readonly send: (down: boolean) => void }) => (
    <div class="cp-row">
      <div class="cp-title">{title}</div>
      <div class="cp-choices">
        <For each={choices()} keyed={(choice) => choice.id}>
          {(choice) => (
            <button
              class={{ 'cp-choice': true, on: choice().on, off: choice().off }}
              onClick={() => press?.id !== choice().id && pick(choice().id)}
              onPointerDown={() => press?.id === choice().id && press.send(true)}
              onPointerUp={() => press?.id === choice().id && press.send(false)}
              onPointerLeave={() => press?.id === choice().id && current.rollHeld !== null && press.send(false)}
            >
              {choice().label}
            </button>
          )}
        </For>
      </div>
    </div>
  )

  return (
    <div class="cp">
      <div class="cp-view" ref={host}>
        {/* 選んだ骨 (関節の玉をクリック) */}
        {picked() && <div class="cp-picked">{picked()}</div>}
        {toast() && <div class="cp-toast">{toast()}</div>}
      </div>
      <div class="cp-panel">
        <div class="cp-row">
          <div class="cp-title">見方</div>
          <ViewCube choices={viewsOf(view())} pick={setView} />
        </div>
        {row('骨', () => bonesOf(boneView()).choices, setBoneView)}
        <div class="cp-row">
          <div class="cp-title">明かり</div>
          <LightingPanel lighting={lighting()} change={setLighting} />
        </div>
        {row(
          '体',
          () => SKINS.map((s) => ({ id: s.id, label: s.label, on: s.id === skin(), off: false })),
          setSkin,
        )}
        {row<Motion>(
          'アクション',
          () => model().gaits,
          (motion) => motion !== 'roll' && send({ type: 'motion', motion }),
          { id: 'roll', send: (down) => send({ type: 'roll', down }) },
        )}
        {row('姿勢', () => model().stances, (stance) => send({ type: 'stance', stance }))}
        {row('持ち物', () => model().helds, (held) => send({ type: 'held', held }))}
        {row('物', () => model().moves, (move) =>
          send(move === 'vaultUp' ? { type: 'vault', up: true } : move === 'vault' ? { type: 'vault', up: false } : move === 'hang' ? { type: 'hang', below: below() } : move === 'ladder' ? { type: 'ladder', above: above(), from: 'bottom' } : move === 'ladderFromTop' ? { type: 'ladder', above: above(), from: 'top' } : { type: move }),
        )}
        {row('下まで', () => belowsOf(below()), setBelow)}
        {row('上まで', () => abovesOf(above()), setAbove)}
        {row('被弾', () => model().hits, (hit) => send({ type: hit }))}
        <div class="cp-row">
          <div class="cp-title">構え</div>
          <div class="cp-choices">
            <For each={model().aims} keyed={(choice) => choice.id}>
              {(choice) => (
                <button class={{ 'cp-choice': true, on: choice().on, off: choice().off }} onClick={() => send({ type: 'aim', held: choice().id })}>
                  {choice().label}
                </button>
              )}
            </For>
            <button class={{ 'cp-choice': true, off: model().fire.off }} onClick={() => send({ type: 'fire' })}>
              {model().fire.label}
            </button>
            {model().left !== null && <span class="cp-progress">{model().left}</span>}
            {model().reload !== null && (
              <button class={{ 'cp-choice': true, off: model().reload?.off ?? true }} onClick={() => send({ type: 'reload' })}>
                リロード
              </button>
            )}
          </div>
        </div>
        <div class="cp-row">
          <div class="cp-title">再生</div>
          <div class="cp-choices">
            <button class={{ 'cp-choice': true, on: frozen() }} onClick={() => setFrozen((f) => !f)}>
              {frozen() ? '再生' : '一時停止'}
            </button>
            {frozen() && <span class="cp-progress">{progress()}</span>}
          </div>
        </div>
        <div class="cp-console">
          <div class="cp-console-head">
            <span>記録</span>
            <button class="cp-console-clear" onClick={() => setLog([])}>
              消す
            </button>
          </div>
          <div class="cp-console-lines">
            <For each={log()}>
              {(item) => (
                <div class={`cp-log cp-log-${item.line.outcome}`}>
                  <span class="cp-log-time">{item.time}</span>
                  <span class="cp-log-command">{item.line.command}</span>
                  <span class="cp-log-outcome">{item.line.outcomeText}</span>
                  <For each={item.line.reasons}>
                    {(r) => (
                      <span class="cp-log-reason">
                        <span class={`cp-log-layer cp-log-layer-${r.layer}`}>{r.layer}</span>
                        {r.text}
                      </span>
                    )}
                  </For>
                  <For each={item.line.changes}>{(c) => <span class="cp-log-change">{c}</span>}</For>
                </div>
              )}
            </For>
          </div>
          <div class="cp-console-state">{stateLineOf(player(), aboveLeft(control()))}</div>
        </div>
        <div class="cp-verdict">{model().verdict}</div>
      </div>
    </div>
  )
}
