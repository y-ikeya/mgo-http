/**
 * 明かりのつまみ。**既定の組 (試写・mgo の舞台) を選ぶボタンと、開くと出る光ごとのつまみ (見出しは「詳細」)。**
 * 値の形と範囲は viewmodel (lighting.ts)。ここは並べて、変えた値を返すだけ。
 *
 * **つまみは作り直さない。** 値は関数で渡し、属性だけを書き換える。値を直に渡すと、動かすたびに
 * つまみごと作り直され、ドラッグが途切れてクリックになり、色の選び皿も閉じた (2026-12-29 本人)
 */
import { For } from 'solid-js'
import { LIGHT_RANGES, presetLighting, presetsOf, type Aim, type DirectedLight, type Lighting } from '../viewmodel/lighting'
import './LightingPanel.css'

type Range = { readonly min: number; readonly max: number; readonly step: number }

function Slider(props: { label: string; value: number; range: Range; unit?: string; set: (v: number) => void }) {
  return (
    <label class="lp-slider">
      <span class="lp-name">{props.label}</span>
      <input
        type="range"
        min={props.range.min}
        max={props.range.max}
        step={props.range.step}
        value={props.value}
        onInput={(e) => props.set(Number(e.currentTarget.value))}
      />
      <span class="lp-value">
        {props.value}
        {props.unit ?? ''}
      </span>
    </label>
  )
}

function Color(props: { value: string; set: (v: string) => void }) {
  return <input class="lp-color" type="color" value={props.value} onInput={(e) => props.set(e.currentTarget.value)} />
}

/** 向きのある光のつまみ。色 (color) を渡した時だけ色の選び皿も出す (太陽は空と同じ色なので出さない) */
function Directed(props: { title: string; light: Aim; color?: string; set: (patch: Partial<DirectedLight>) => void }) {
  return (
    <div class="lp-group">
      <div class="lp-head">
        {props.title}
        {props.color !== undefined && <Color value={props.color} set={(color) => props.set({ color })} />}
        {props.color === undefined && <span class="lp-sub">色は空と同じ</span>}
      </div>
      <Slider label="強さ" value={props.light.intensity} range={LIGHT_RANGES.intensity} set={(intensity) => props.set({ intensity })} />
      <Slider label="横" value={props.light.azimuth} range={LIGHT_RANGES.azimuth} unit="°" set={(azimuth) => props.set({ azimuth })} />
      <Slider label="高さ" value={props.light.elevation} range={LIGHT_RANGES.elevation} unit="°" set={(elevation) => props.set({ elevation })} />
    </div>
  )
}

export default function LightingPanel(props: { lighting: Lighting; change: (next: Lighting) => void }) {
  const sky = (patch: Partial<Lighting['sky']>) => props.change({ ...props.lighting, sky: { ...props.lighting.sky, ...patch } })
  const light = (key: 'sun' | 'rim') => (patch: Partial<DirectedLight>) =>
    props.change({ ...props.lighting, [key]: { ...props.lighting[key], ...patch } })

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
        <summary>詳細</summary>
        <Slider label="露出" value={props.lighting.exposure} range={LIGHT_RANGES.exposure} set={(exposure) => props.change({ ...props.lighting, exposure })} />
        <div class="lp-group">
          <div class="lp-head">
            空
            <Color value={props.lighting.sky.color} set={(color) => sky({ color })} />
            <span class="lp-sub">地面</span>
            <Color value={props.lighting.sky.ground} set={(ground) => sky({ ground })} />
          </div>
          <Slider label="強さ" value={props.lighting.sky.intensity} range={LIGHT_RANGES.intensity} set={(intensity) => sky({ intensity })} />
        </div>
        <Directed title="太陽" light={props.lighting.sun} set={light('sun')} />
        <Directed title="縁" light={props.lighting.rim} color={props.lighting.rim.color} set={light('rim')} />
      </details>
    </div>
  )
}
