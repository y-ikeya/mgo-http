/**
 * 試写の明かり。**空・太陽・縁の 3 つの光と、全体の明るさ (露出)。** 画面のつまみで変えられる。
 *
 * 試写のための明かりで、ゲームの舞台の明かりではない (mgo の舞台の明かりは「mgo の舞台」の組で似せる)。
 * 向きは体を中心にした角度で持つ — 横の角度は体の正面 (+Z) を 0° として右回り (+X が 90°)、高さは水平が 0°・真上が 90°。
 * three は読まない。描く側 (scene) はここの値の通りに光を置くだけ
 */

/** 向きのある光 (太陽・縁) */
export interface DirectedLight {
  /** 強さ (three の intensity) */
  readonly intensity: number
  /** 横の角度 (°)。体の正面が 0、右回り */
  readonly azimuth: number
  /** 高さ (°)。水平が 0、真上が 90 */
  readonly elevation: number
  /** 色 (#rrggbb) */
  readonly color: string
}

export interface Lighting {
  /** 全体の明るさ (トーンマッピングの露出) */
  readonly exposure: number
  /**
   * 背景の色 (#rrggbb)。**光ではない** — 体の照らされ方は変わらない。空の光の色を変えても背景は変わらないので
   * 別に持つ (2026-12-29 本人「空の色を変えてるのに preview の空の色が変わらない」)
   */
  readonly background: string
  /** 空の光 (上と下で色を分けた、向きの無い光)。体に当たる色で、背景の色ではない */
  readonly sky: { readonly intensity: number; readonly color: string; readonly ground: string }
  /** 主の光 */
  readonly sun: DirectedLight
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
    background: '#1d2229',
    sky: { intensity: 2.2, color: '#dfe8f2', ground: '#4a4f56' },
    sun: { intensity: 2.6, azimuth: 34, elevation: 48, color: '#ffffff' },
    rim: { intensity: 1.4, azimuth: -146, elevation: 35, color: '#bcd2ff' },
  },
  // mgo の晴れの舞台 (world/stage.ts の buildLights・clear、calibration.ts の露出 3.0)。
  // 縁の光は無い。mgo は空の色を映す環境マップ (強さ 0.5) も置いているが、ここには無い
  mgo: {
    exposure: 3.0,
    // mgo の地平の空の色 (clear の horizon)
    background: '#bcd2e4',
    sky: { intensity: 1.2, color: '#bcd2e4', ground: '#6b6055' },
    sun: { intensity: 3.6, azimuth: 56, elevation: 54, color: '#fff4e6' },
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
  exposure: { min: 0.5, max: 5, step: 0.1 },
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
  const light = (d: DirectedLight | undefined) =>
    !!d && [d.intensity, d.azimuth, d.elevation].every(Number.isFinite) && typeof d.color === 'string'
  return !!l && Number.isFinite(l.exposure) && typeof l.background === 'string' && !!l.sky && Number.isFinite(l.sky.intensity) && light(l.sun) && light(l.rim)
}
