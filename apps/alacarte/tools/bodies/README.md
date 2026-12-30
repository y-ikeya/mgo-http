# alacarte だけの体

`tools/in_place.ts` は、ここに `<体>.glb` があれば共有の glb の代わりに使い、soldier の型を全部移す (根元の `tools/merge_all_clips.js`)。
中身は骨格と体の形だけ (型は持たない)。

| 体 | 作り方 |
|---|---|
| `soldier_xbot` | 共有の `soldier_xbot.glb` の体を、骨ごとに soldier の骨の位置・向き・長さへ写して固め (頂点を骨の重みどおりに動かす)、soldier の骨格に付け直した (2026-12-30)。腕は短く、首は短く、背は少し低くなる。材質は元のまま |

骨の長さが soldier と同じなので、soldier で直した型 (手を縁に留める・縁の高さをそろえる) が X Bot でもそのまま合う。
