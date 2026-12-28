# mgo から写した物

alacarte は apps ごとに domain を持ち、最後に mgo と統合する (2026-12-28 本人)。
mgo の物を使う時は**写してから alacarte の形に直す**。写すたびにここへ 1 行足す — 統合の時に突き合わせる地図。

| alacarte の物 | mgo の元 (コミット) | 写し方 | 変えた所・落とした物 |
|---|---|---|---|
| `src/domain/player/body.ts` | `src/domain/player/stance.ts`・`locomotion.ts`・`moves.ts` (49b374a) | 読んで書いた (写していない) | 動き 3 段 × 姿勢 3 つ × 持ち物 (M4・素手) だけ。伏せて走れない、の決まりは mgo の PRONE_SPEED_SCALE の考え方から |
| `src/presentation/viewmodel/pose.ts` | `src/presentation/scene/actor/animation.ts` の LOWER_CLIPS・m4 の上半身の表・手ぶらの上半身の表 (49b374a) | 表の中身を写した | 判断だけを抜き出して純粋な関数に。mgo は表と流す仕掛けが同じファイル |
| `src/presentation/scene/character.ts` | `src/presentation/scene/assets.ts` (読み込み)・`actor/animation.ts` (上下に分けて流す)・`arms/weapon.ts` (右手へ) (49b374a) | 要る所だけ書き直した | **落とした**: 腰のねじれ 31° の打ち消し (UPPER_TWIST_FIX)、しゃがみの上半身の旋回、腕の IK、構え、体の材質の差し替え (skinShading)、KTX2 の絵。試写で崩れて見える組み合わせは Blender で全身の型を作る候補 |
| `src/presentation/scene/holds.ts` | `src/presentation/scene/arms/holds.generated.ts` の m4 (49b374a) | 値をそのまま写した | 構えていない時の 3 つ (standHold・crouchHold・proneHold) だけ |
