# alacarte だけの型

`tools/in_place.ts` が写し (`public/models/`) を作る時に、ここの `<型の名前>.glb` で同じ名前の型を差し替える。
中身は骨格と型 1 本だけ。共有の `packages/assets` は変えない。

| 型 | 直したこと | 元 |
|---|---|---|
| `hang_climb` | 体を引き上げる間 (1〜11 コマ)、手を縁に留める (IK)。12〜15 コマで元の動きへ戻す。全体を 0.32m 上げて、始めの手を `hang_drop` の終わり (1.75m) にそろえた | `tools/raw/BracedHangToCrouch.fbx` |
| `hang_left` / `hang_right` | 腰を 0.59m 下げて、始めの手を 1.75m にそろえた。動きは変えていない | `tools/raw/BracedHangLeft.fbx` / `BracedHangRight.fbx` を `tools/retarget_clip.py` に通した物 |

書き出しは Blender から (2026-12-30)。体の形と絵は入れない (骨格だけ選んで書き出す)。

X Bot は体つきを soldier の骨に合わせて作り直した体 (`../bodies/soldier_xbot.glb`) を使うので、ここの型がそのまま合う。
