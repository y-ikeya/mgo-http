/**
 * 試写の明かり。**空・太陽・縁の 3 つの光と、全体の明るさ (露出)。** 光は画面のつまみで変えられる。
 * **露出と空の強さは組 (試写・mgo の舞台) ごとに固定で、つまみは出さない** (2026-12-29 本人「露出は固定でいい」「空の強さも固定で」)。
 * 空の強さは影の側の明るさ — 太陽との比が明暗の差になるので、明暗の差は組で決まり、太陽の強さだけを手で動かす。
 *
 * 試写のための明かりで、ゲームの舞台の明かりではない (mgo の舞台の明かりは「mgo の舞台」の組で似せる)。
 * 向きは体を中心にした角度で持つ — 横の角度は体の正面 (+Z) を 0° として右回り (+X が 90°)、高さは水平が 0°・真上が 90°。
 * three は読まない。描く側 (scene) はここの値の通りに光を置くだけ
 */

/** 向きのある光の、強さと向き */
export interface Aim {
  /** 強さ (three の intensity) */
  readonly intensity: number
  /** 横の角度 (°)。体の正面が 0、右回り */
  readonly azimuth: number
  /** 高さ (°)。水平が 0、真上が 90 */
  readonly elevation: number
}

/** 向きと色のある光 (縁) */
export interface DirectedLight extends Aim {
  /** 色 (#rrggbb) */
  readonly color: string
}

export interface Lighting {
  /** 全体の明るさ (トーンマッピングの露出) */
  readonly exposure: number
  /**
   * 空。**上の色が背景の色でもあり、体に上から当たる光の色でもある** (空が見えていて、その空が照らす)。
   * 下の色は地面から照り返す光の色。背景と空の光を分けていたら「一緒じゃない?」(2026-12-29 本人)
   */
  readonly sky: { readonly intensity: number; readonly color: string; readonly ground: string }
  /** 主の光。**色は空と同じ** (2026-12-29 本人「空の色と太陽の色は一緒でいい」) */
  readonly sun: Aim
  /** 背中からの縁の光 (暗い服の輪郭を背景から浮かせる) */
  readonly rim: DirectedLight
}

export type LightingPreset = 'preview' | 'mgo'
const PRESET_LABEL: Record<LightingPreset, string> = { preview: '試写', mgo: 'mgo の舞台' }
export const LIGHTING_PRESETS: readonly LightingPreset[] = ['preview', 'mgo']

const PRESETS: Record<LightingPreset, Lighting> = {
  // 前からの明かり。体の素材が暗い色なので明るめ
  preview: {
    exposure: 2.4,
    sky: { intensity: 2.2, color: '#dfe8f2', ground: '#4a4f56' },
    sun: { intensity: 2.6, azimuth: 34, elevation: 48 },
    rim: { intensity: 1.4, azimuth: -146, elevation: 35, color: '#bcd2ff' },
  },
  // mgo の晴れの舞台 (world/stage.ts の buildLights・clear、calibration.ts の露出 3.0)。
  // 縁の光は無い。mgo は空の色を映す環境マップ (強さ 0.5) も置いているが、ここには無い
  mgo: {
    exposure: 3.0,
    sky: { intensity: 1.2, color: '#bcd2e4', ground: '#6b6055' },
    sun: { intensity: 3.6, azimuth: 56, elevation: 54 },
    rim: { intensity: 0, azimuth: -146, elevation: 35, color: '#bcd2ff' },
  },
}

export function presetLighting(preset: LightingPreset): Lighting {
  return PRESETS[preset]
}

/** 今の明かりがどの組と同じか (つまみで変えたら null) */
export function presetOf(lighting: Lighting): LightingPreset | null {
  return LIGHTING_PRESETS.find((p) => JSON.stringify(PRESETS[p]) === JSON.stringify(lighting)) ?? null
}

export function presetsOf(lighting: Lighting): readonly { id: LightingPreset; label: string; on: boolean; off: boolean }[] {
  const current = presetOf(lighting)
  return LIGHTING_PRESETS.map((id) => ({ id, label: PRESET_LABEL[id], on: id === current, off: false }))
}

/** 光の来る向き (体の中心から光への、長さ 1 の向き)。+Y が上、+Z が体の正面 */
export function directionOf(light: Pick<DirectedLight, 'azimuth' | 'elevation'>): { x: number; y: number; z: number } {
  const a = (light.azimuth * Math.PI) / 180
  const e = (light.elevation * Math.PI) / 180
  return { x: Math.cos(e) * Math.sin(a), y: Math.sin(e), z: Math.cos(e) * Math.cos(a) }
}

/** つまみの範囲 (画面が並べる) */
export const LIGHT_RANGES = {
  intensity: { min: 0, max: 6, step: 0.1 },
  azimuth: { min: -180, max: 180, step: 1 },
  elevation: { min: -10, max: 90, step: 1 },
} as const

/**
 * URL の ?light= から読む。組の名前 (?light=mgo) か、明かりを丸ごと書いた JSON。読めなければ試写の組。
 * 人に同じ明かりを渡すため
 */
export function lightingFrom(query: URLSearchParams): Lighting {
  const text = query.get('light')
  if (!text) return PRESETS.preview
  if (LIGHTING_PRESETS.includes(text as LightingPreset)) return PRESETS[text as LightingPreset]
  try {
    const value = JSON.parse(text) as Lighting
    return isLighting(value) ? value : PRESETS.preview
  } catch {
    return PRESETS.preview
  }
}

/** URL の ?light= に書く値。組のままなら名前だけ */
export function lightingQuery(lighting: Lighting): string {
  return presetOf(lighting) ?? JSON.stringify(lighting)
}

function isLighting(v: unknown): v is Lighting {
  const l = v as Lighting
  const aim = (d: Aim | undefined) => !!d && [d.intensity, d.azimuth, d.elevation].every(Number.isFinite)
  return (
    !!l && Number.isFinite(l.exposure) && !!l.sky && Number.isFinite(l.sky.intensity) && aim(l.sun) && aim(l.rim) && typeof l.rim.color === 'string'
  )
}
