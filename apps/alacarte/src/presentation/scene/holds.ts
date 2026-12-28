/**
 * M4 の持ち方 (右手の骨の空間での、銃の模型の置き場所)。
 *
 * mgo の presentation/scene/arms/holds.generated.ts (49b374a) の m4 から、構えていない時の 3 つだけを写した。
 * 元は tools/holds/export_holds.sh が Blender の見本 (weapon_poses.blend) から書き出す物。
 * **手で直さない** — 直すなら見本を直して書き出し直し、ここも写し直す (PORTED.md)
 */
export const M4_HOLDS = {
    crouchHold: { position: [-5.374, -27.4709, -1.5999], quaternion: [0.53052, 0.44858, -0.39269, 0.6026], scale: 117.41 },
    proneHold: { position: [-10.7325, -24.6007, 2.5163], quaternion: [0.48681, 0.51238, -0.50718, 0.4932], scale: 117.41 },
    standHold: { position: [-7.8992, -26.9561, -2.8306], quaternion: [0.53684, 0.50949, -0.43864, 0.50972], scale: 117.41 },
} as const satisfies Record<string, { readonly position: readonly [number, number, number]; readonly quaternion: readonly [number, number, number, number]; readonly scale: number }>
