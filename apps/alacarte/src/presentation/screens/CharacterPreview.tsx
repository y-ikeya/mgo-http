/**
 * キャラの試写。**右で状態を選ぶと、左の体がその通りに動く。**
 *
 * 作った domain (体の状態の決まり) を目で確かめる画面。押せるか・何を流すかは viewmodel が答え、
 * ここはそれを並べるだけ
 */
import { For, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import { handle, start as startControl, type Command, type Control } from '../../application/control'
import { logLineOf, stateLineOf, type LogLine } from '../viewmodel/log'
import { SHOT, poseOf } from '../viewmodel/pose'
import { SKINS, boneLabel, bonesOf, previewOf, rulerOf, rulerShown, startFrom, viewsOf, type BoneView, type Choice, type Skin, type View } from '../viewmodel/preview'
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
  let current: Control = startControl(start.body, start.rolling)
  const [control, setControl] = createSignal<Control>(current)
  const body = () => control().body
  const [skin, setSkin] = createSignal<Skin>(start.skin)
  const [view, setView] = createSignal<View>(start.view)
  const [boneView, setBoneView] = createSignal<BoneView>(start.bones)
  const [picked, setPicked] = createSignal<string | null>(null)
  const [toast, setToast] = createSignal<string | null>(null)
  const [lighting, setLighting] = createSignal<Lighting>(lightingFrom(new URLSearchParams(location.search)))
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  const model = () => previewOf(body(), control().rolling)
  let host!: HTMLDivElement
  let stage: PreviewStage | null = null

  onSettled(() => {
    stage = new PreviewStage(host)
    // 手元の開発の時だけ、コンソールから中を覗けるように
    if (import.meta.env.DEV) (window as unknown as { stage: PreviewStage }).stage = stage
    stage.character.setPose(poseOf(body()))
    stage.setRuler(rulerOf(body()), rulerShown(view()))
    stage.setView(view())
    stage.setLighting(lighting())
    stage.onPick = (bone) => setPicked(bone ? boneLabel(bone.name, bone.height) : null)
    stage.setBones(boneView(), bonesOf(boneView()).bodyOpacity)
    void stage.character.setSkin(skin())
  })
  onCleanup(() => stage?.dispose())

  createEffect(body, (next) => {
    stage?.character.setPose(poseOf(next))
    stage?.setRuler(rulerOf(next), rulerShown(view()))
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
    current = result.control
    setControl(current)
    // 時間が進んだだけで何も起きなければ記録しない (毎コマ来る)
    if (cmd.type !== 'tick' || result.events.length > 0) {
      const time = new Date().toLocaleTimeString('ja-JP', { hour12: false })
      setLog((lines) => [{ id: ++logId, time, line: logLineOf(result.entry) }, ...lines].slice(0, LOG_MAX))
    }
    if (result.events.includes('shot')) stage?.character.shoot(SHOT)
  }
  /** 最中の動作の型が流れ終わったら知らせる */
  onSettled(() => {
    // 1 回だけ流す型は振りかぶりにもある。最中の動作 (転がる・投げる) の型が終わった時だけ知らせる
    // リロードの終わりは domain が時間で決める (tick) ので、型の終わりは知らせない
    // リロードの終わりは domain が時間で決める (tick)。ほかの動作は型の終わりで終わる
    if (stage) stage.character.onFinished = () => current.body.act !== null && current.body.act !== 'reload' && send({ type: 'actDone' })
    // リロードは domain が時間で進める
    if (stage) stage.onFrame = (dt) => current.body.act === 'reload' && send({ type: 'tick', dt })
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

  const row = <T extends string>(title: string, choices: readonly Choice<T>[], pick: (id: T) => void) => (
    <div class="cp-row">
      <div class="cp-title">{title}</div>
      <div class="cp-choices">
        <For each={choices}>
          {(choice) => (
            <button
              class={{ 'cp-choice': true, on: choice.on, off: choice.off }}
              onClick={() => pick(choice.id)}
            >
              {choice.label}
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
        {row('骨', bonesOf(boneView()).choices, setBoneView)}
        <div class="cp-row">
          <div class="cp-title">明かり</div>
          <LightingPanel lighting={lighting()} change={setLighting} />
        </div>
        {row(
          '体',
          SKINS.map((s) => ({ id: s.id, label: s.label, on: s.id === skin(), off: false })),
          setSkin,
        )}
        {row('アクション', model().gaits, (motion) => send({ type: 'motion', motion }))}
        {row('姿勢', model().stances, (stance) => send({ type: 'stance', stance }))}
        {row('持ち物', model().helds, (held) => send({ type: 'held', held }))}
        {row('物', model().moves, (move) => send(move === 'vaultUp' ? { type: 'vault', up: true } : move === 'vault' ? { type: 'vault', up: false } : { type: move }))}
        {row('被弾', model().hits, (hit) => send({ type: hit }))}
        <div class="cp-row">
          <div class="cp-title">構え</div>
          <div class="cp-choices">
            <For each={model().aims}>
              {(choice) => (
                <button class={{ 'cp-choice': true, on: choice.on, off: choice.off }} onClick={() => send({ type: 'aim', held: choice.id })}>
                  {choice.label}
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
          <div class="cp-console-state">{stateLineOf(body())}</div>
        </div>
        <div class="cp-verdict">{model().verdict}</div>
      </div>
    </div>
  )
}
