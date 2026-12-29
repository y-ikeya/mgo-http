/**
 * 明かりのつまみ。**既定の組 (試写・mgo の舞台) を選ぶボタンと、開くと出る光ごとのつまみ。**
 * 値の形と範囲は viewmodel (lighting.ts)。ここは並べて、変えた値を返すだけ
 */
import { For } from 'solid-js'
import { LIGHT_RANGES, presetLighting, presetsOf, type DirectedLight, type Lighting } from '../viewmodel/lighting'
import './LightingPanel.css'

export default function LightingPanel(props: { lighting: Lighting; change: (next: Lighting) => void }) {
  const slider = (label: string, value: number, range: { min: number; max: number; step: number }, set: (v: number) => void, unit = '') => (
    <label class="lp-slider">
      <span class="lp-name">{label}</span>
      <input type="range" min={range.min} max={range.max} step={range.step} value={value} onInput={(e) => set(Number(e.currentTarget.value))} />
      <span class="lp-value">
        {value}
        {unit}
      </span>
    </label>
  )
  const color = (value: string, set: (v: string) => void) => (
    <input class="lp-color" type="color" value={value} onInput={(e) => set(e.currentTarget.value)} />
  )
  const directed = (title: string, key: 'sun' | 'rim') => {
    const light = () => props.lighting[key]
    const set = (patch: Partial<DirectedLight>) => props.change({ ...props.lighting, [key]: { ...light(), ...patch } })
    return (
      <div class="lp-group">
        <div class="lp-head">
          {title}
          {color(light().color, (c) => set({ color: c }))}
        </div>
        {slider('強さ', light().intensity, LIGHT_RANGES.intensity, (v) => set({ intensity: v }))}
        {slider('横', light().azimuth, LIGHT_RANGES.azimuth, (v) => set({ azimuth: v }), '°')}
        {slider('高さ', light().elevation, LIGHT_RANGES.elevation, (v) => set({ elevation: v }), '°')}
      </div>
    )
  }
  const sky = (patch: Partial<Lighting['sky']>) => props.change({ ...props.lighting, sky: { ...props.lighting.sky, ...patch } })

  return (
    <div class="lp">
      <div class="cp-choices">
        <For each={presetsOf(props.lighting)}>
          {(choice) => (
            <button class={{ 'cp-choice': true, on: choice.on }} onClick={() => props.change(presetLighting(choice.id))}>
              {choice.label}
            </button>
          )}
        </For>
      </div>
      <details class="lp-details">
        <summary>つまみ</summary>
        {slider('露出', props.lighting.exposure, LIGHT_RANGES.exposure, (v) => props.change({ ...props.lighting, exposure: v }))}
        <div class="lp-group">
          <div class="lp-head">
            空
            {color(props.lighting.sky.color, (c) => sky({ color: c }))}
            <span class="lp-sub">地面</span>
            {color(props.lighting.sky.ground, (c) => sky({ ground: c }))}
          </div>
          {slider('強さ', props.lighting.sky.intensity, LIGHT_RANGES.intensity, (v) => sky({ intensity: v }))}
        </div>
        {directed('太陽', 'sun')}
        {directed('縁', 'rim')}
      </details>
    </div>
  )
}
