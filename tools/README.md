# tools

素材を作るためのスクリプト群。ゲーム本体からは呼ばれず、手で走らせる。

Blender はパスを通していないので、フルパスで叩く:

```
BLENDER=/Applications/Blender.app/Contents/MacOS/Blender
```

## ステージ

普段の流れはこう:

```
bun run stage        # tools/stage_*.blend を見張って、保存されたら書き出す
bun run stage mall   # 複数あるときは名前で選ぶ
```

Blender で `Ctrl+S` を押すと glb が作り直され、Vite がページを読み直す。
手で書き出す手順を挟まないのは、「直したのに反映されていない状態で見比べる」が
一番面倒な詰まり方だから。

| | |
|---|---|
| `watch_stage.ts` | 保存を見張って書き出す。**普段使うのはこれ** |
| `export_stage.py` | 1 回だけ書き出す。書き出す前に形を検証する |

書き出した glb は最後に `gltfpack` (bun install で入る) を通して頂点を詰める (量子化 + meshopt 圧縮、形は 3〜5 分の 1)。読む側は GLTFLoader に MeshoptDecoder を渡している。1cm 未満のベベルは書き出しで外す (見えないのに三角を 5 倍にする)。

書き出されるのは 2 つ:

| | |
|---|---|
| `packages/assets/models/stage.glb` | 見た目と、クライアント側の当たり判定 |
| `packages/assets/models/stage.json` | 箱の位置と寸法だけ。**サーバーが遮蔽の判定に使う** |

サーバーが glb を解析する必要は無い。要るのは箱の形だけで、それは書き出しのときに
分かっている。同時に書くので、片方だけ古い形を見ていることが起きない。
| `make_stage.py` | 白紙から叩き台を起こす。**ステージは `stage_<名前>.blend`**。既にあれば**拒否する** |
| `make_lab.py` | 検証場 (stage_lab) を起こす。段の列・窓・低い通路・階段と床・堀・梯子・的。**上書きする** (叩き台で、手で育てない)。部屋 foxtrot で遊べる。URL に `?debug` を付けると HUD に旗と阻まれている理由が出る |

### 書き出しのときに調べていること

Blender の中では問題なく見えるのに、ゲームに入れて初めて壊れているのが分かる、
を減らすための検査。

- **90 度の倍数でない回転** — 判定は回す前の箱になるので、斜めの壁は思った形にならない
- **厚みの無い箱** — 判定が消える
- **知らない札** — `metall_` のような打ち間違いは、黙って既定の材質になる
- **置き物の細かさ** — 1 つ 400 枚を超える形は間引く (木箱は 1,600 → 400)。壁や床 (12 枚) は触らない
- **内向きの法線** — Plane を E で押し出した箱は面が内を向き、上面が透けて底の絵が見える。札を持つ箱は外向きに直して書き出す (Blender で直すなら Shift+N)

材質ごとの個数も出る。札の付け忘れは数を見ると気づける。

### ステージを作るときの制約

当たり判定は **XZ 平面の AABB + 上面の高さ**しか持っていない。

- 軸に沿った箱だけ。回した壁は回す前の箱として判定される
- アーチやトンネルの下はくぐれない。屋根は架けられない (壁で囲った中庭にする)
- 斜面は段の積み重ね。**ジャンプが無い**ので 1 段は 0.25m 以下 (`domain/player/moving.ts` の `STEP_UP`)
- 跳び越えられる物 (窓枠・塀・木箱・土嚢) は上面を足元から **0.3〜1.2m** に。段差 (0.25) との間 (0.26〜0.29m) は上がれず跳べもしないので置かない。目の前で F (○) を押すと跳び越える (`soldier.ts` の `vault`)。その上に 1m の隙間と、2m 先に床が要る

基地は `meta_` で始まり `base` を含む空 (Empty) で置く (`meta_baseBlue` /
`meta_baseRed`)。高さは真下の床に落とすので浮かせてよい。**書き出しが基地の
真ん中に工具箱を置く** (`tools/props/crate.blend` の `wood_toolbox`、筏の基地に
ある古い軍用の箱)。自分の .blend に箱を持っているステージ (名前に `toolbox` か
`old_military_crate`) には置かない。

オブジェクト名の接頭辞で役割を宣言する:

| 名前 | 意味 |
|---|---|
| `vis_◯◯` | 描画だけ。判定しない |
| `col_◯◯` | 判定だけ。描画しない |
| `metal_◯◯` | 錆びた金属。**見た目と足音の両方**が変わる |
| `concrete_◯◯` | コンクリート |
| `brick_◯◯` | 煉瓦。音と当たりはコンクリート。絵は自前 (材質に絵を繋いでおく) |
| `wood_◯◯` | 木。テクスチャの繰り返しが細かい (板の幅が見えるため) |
| `ladder_◯◯` | 梯子。登れる。材質の札の後ろでもよい (`metal_ladder_1`) |
| `◯◯stair◯◯` | 階段。**人が歩く面は書き出しが坂の板に置き換える** (段を踏むと頭が段ごとに跳ねるため)。見た目・弾・視線は段のまま。`vis_` を付けても坂は敷く。自分で `col_` を置いた階段には敷かない。板は箱の下端から上端へ張るので、最上段の天面は上の床と同じ高さにしておく |
| `sand_bag◯◯` | 土嚢。**人の層は袋ごとの箱** (足元は袋の外接、天面はその真上に積まれた袋の一番高い所で、列に沿って平ら)、弾・視線は袋のまま。積み全体を 1 箱にすると折れた列が板になって跳べず上に乗る。跳べるかは箱の天面で決まる (足元から 0.3〜1.2m)。1.2m を越えた積みと 0.25〜0.3m の積みは書き出しの記録に名前が出る |
| `◯◯bench◯◯` `◯◯table◯◯` | ベンチ・机。**人の層は座面 (+ 背もたれ) の箱と、地面に着いた脚の柱だけ**。脚をつなぐ貫は絵だけなので、伏せて下に潜れる (座面の下が 0.55m 以上の物)。弾・視線は形のまま |
| `◯◯boxcol` / `◯◯nobox` | **人の層を外枠の箱にする / しない。** 面が多い物 (400 枚超) は書き出しが「外枠が形を写しているか」を見て箱に置き換えるが、札で決め打ちできる。`boxcol` は蓋の開いた箱 (基地の軍用ケース) のように中が空でも人には箱でよい物に。足が開口から中へ落ちて跳ねるのを防ぐ。`nobox` は窪みに入れる塔のように箱にすると入れなくなる物に。弾・視線は形のまま |
| `ref_◯◯` | 書き出しから除外 (寸法の物差し) |
| `fx_smoke_◯◯` (Empty) | **煙。** その場所から煙が上がり続ける (fx/stageSmoke.ts)。Empty の拡大率が湧く範囲と玉の大きさ。当たりも音も無い |
| `fx_spark_◯◯` (Empty) | **火花。** 数秒に 1 度ぱっと散る (fx/stageSparks.ts)。電線の継ぎ目に |
| `fx_cbox_◯◯` (Empty) | **誰も入っていないダンボール。** 被る箱と同じ絵・寸法 (actor/box.ts の EmptyBoxes)。Empty の Z 回転が向き、拡大率が大きさ。真下の床に置く。**人は止まり、弾は通り、視線は遮る** (書き出しが人の層に箱を入れる)。触れると一度だけ揺れる (審判が見つけて全員へ配る。apps/mgo/server/arms/cbox.ts) |
| `sun◯◯` (Sun ランプ) | **太陽。** 向き・色・強さを json に書き、ゲームの平行光がそれに揃う (Blender の Material Preview で scene lights / world を使えば影の向きが同じに見える)。強さ 3.0 がゲームの既定の明るさ。無ければコード側の既定 |
| `◯◯_nouv` | **UV を触らない。**焼き込んだ絵を持つ物に付ける (後置き)。材質に絵が繋がっていて面が多い物 (木箱など 60 面超) は付けなくても触らない。箱に繰り返しの絵を貼った物は貼り直す |
| 札なし | 描画も判定もする / 材質は金属 |

**繰り返しの絵と焼き込んだ絵は別。** 書き出しは材質の札が付いた物の UV を
立方投影で貼り直す。板・金属・コンクリートのように**繰り返す絵**なら箱の
大きさが変わっても伸びないが、持ち込んだモデルのように**1 枚に焼き込んだ絵**は
作り直すと崩れる。そういう物には `_nouv` を後置きする
(`wood_box_nouv` = 木の音と足音を持つが、絵は自前)。

札は組み合わせられる (`col_metal_wall`)。持ち込みのモデル (Sketchfab) は根の空 (Empty) に札を付ければよい — 書き出しが子のメッシュへ写す (`metal_rustCar1` の下の `Plane_Details_0` は金属の車として当たる)。Blender は複製すると名前の末尾に `.001` を足すので、**先頭に置く**ほうが壊れにくい。

**Blender 側でマテリアルを組む必要はない。** テクスチャはゲームが持っていて、
UV も箱の大きさに合わせてゲーム側で作り直している (Blender で貼った UV は
大きさの違う箱で伸び縮みしてしまう)。名前で材質を宣言するだけでよい。

## キャラクター

| | |
|---|---|
| `convert_character.py` | FBX 群 → 1 つの glb。設定ファイルを引数に取る。最後に gltfpack で詰める (ステージと同じ meshopt 圧縮) |
| `pack_glb.js` | 変換済みの glb を後から詰める。`convert_character.py` の最後とフラグを揃えてある |
| `unpack_glb.js` | 詰めた glb をバイト列を読める形に戻す。`pack_glb.js` の逆 |
| `soldier.json` | **どの FBX がどのクリップになったか**の対応表。32 本ぶん |
| `bake_stage.py` | ステージに**空の見え方**を焼く (頂点色)。単体で回すと .blend に保存する。書き出しに `-- --bake [試行回数]` を付ければ読み込んだ複製に焼いて .blend は触らない (city は 20 秒ほど)。形を共有している物 (Alt+D) は焼かれず一様の明るさ |
| `merge_clip.js` | 既存の glb にクリップだけ追加する。全体を作り直さずに済む |
| `retime_clip.js` | クリップ 1 本の速さをファイルの側で変える (キーの時刻を 1/倍率)。`vault` は 1.2 倍にしてある (2026-10-30)。`--as <名前>` で元を残して速い写しを足す — 散弾で倒れる `sweep_shotgun` は `sweep` の 1.6 倍 (2026-11-02、全部の皮) |
| `split_clip.js` | **クリップを 2 本に割る。** 境目の姿勢は補間して両方に入れる |

```
# 全部作り直す (元の FBX が全部要る)
$BLENDER -b --factory-startup --python tools/convert_character.py -- tools/soldier.json

# 1 本だけ足す
$BLENDER -b --factory-startup --python tools/convert_character.py -- one.json
bun tools/merge_clip.js packages/assets/models/soldier.glb new.glb sneak out.glb
```

**glb のバイト列を直接読む道具は、圧縮前の glb に使うこと。**
対象は merge_clip / merge_all_clips / retime_clip / split_clip / turn_clip /
fit_height / strip_bone_moves / shrink_glb。リポジトリの兵士 glb は meshopt
圧縮済みで、圧縮した物に使うと圧縮されたバイト列を float の並びだと思って
静かに壊すので、**道具の側で先に弾く**ようにしてある。手順は:
`bun tools/unpack_glb.js` で素に戻す (量子化は残るがバイト列は読める形になる)
→ 道具で足す → `bun tools/pack_glb.js` で詰め直す。

### 作り直したら投擲を割り直すこと

`convert_character.py` で全部作り直すと `throw` と `prone_throw` が 1 本ずつに
戻る。**割り直さないと手榴弾が投げられない** (コードは `throw_windup` /
`throw_release` を探す。伏せのほうは無ければ立ちへ落ちるので、投げられなくは
ならないが伏せの型が出ない)。

```
bun tools/split_clip.js packages/assets/models/soldier.glb throw 1.5 throw_windup throw_release
bun tools/split_clip.js packages/assets/models/soldier.glb prone_throw 0.95 prone_throw_windup prone_throw_release
```

1.5 秒は手が一番後ろ (腰から -0.48m) かつ高い (1.57m) 位置の実測値。ここで割ると
腕を引き切った形が前半の最後になり、`clampWhenFinished` がそのまま保持になる。

伏せの 0.95 秒も同じで、腕を上げたまま止まる所。**放す割合は型ごとに違う** —
手が一番高くなるのが立ちは後半の 23%、伏せは 38% (`knobs.ts` の
`GRENADE_RELEASE_RATIO` / `PRONE_GRENADE_RELEASE_RATIO`)。

### 横への転がりは後半だけ使う

`proneTurn.fbx` は**1 回転**する型 (うつ伏せ → 仰向け → うつ伏せ、1.13 秒)。
使うのは仰向けから戻る後半だけで、そこが吹き飛ばされた所から這い出す繋ぎになる
(転ぶ型 `sweep` は仰向けで終わる)。

```
bun tools/split_clip.js proneturn.glb prone_turn 0.30 prone_roll_up   prone_roll_rest
bun tools/split_clip.js proneturn.glb prone_roll_rest 0.50 prone_roll_down prone_roll_tail
bun tools/merge_clip.js packages/assets/models/soldier.glb proneturn.glb prone_roll_down packages/assets/models/soldier.glb
```

0.30 秒が仰向けになり切る所 (腹が真上を向く)、そこから 0.50 秒でうつ伏せへ戻る。
残り 0.33 秒は寝たまま動かない尾なので捨てる。**取り込むのは
`prone_roll_down` の 1 本だけ** — 前半 (`prone_roll_up`) は、仰向けで止まれる
姿勢を足すときに要る。

### 姿勢だけが欲しいときは両端を切り出す

しゃがみの脱力と構えは `kneeAim.fbx` 1 本の**両端**を使っている。始まりが銃を
下ろした形、終わりが構え。間の振り上げは上半身レイヤーの混ぜ合わせが作るので
要らない。

```sh
# 単体の glb にしてから、両端 3 標本ずつを切り出して 2 本だけ取り込む
$BLENDER -b --factory-startup --python tools/convert_character.py -- tools/raw/kneeaim.json
bun tools/split_clip.js kneeaim.glb knee_aim 0.067 knee_relaxed knee_rest
bun tools/split_clip.js kneeaim.glb knee_rest 0.700 knee_swing knee_ready
bun tools/merge_clip.js packages/assets/models/soldier.glb kneeaim.glb knee_relaxed packages/assets/models/soldier.glb
bun tools/merge_clip.js packages/assets/models/soldier.glb kneeaim.glb knee_ready  packages/assets/models/soldier.glb
```

**切り分けは取り込む前に済ませる。** soldier.glb の中で割ると、要らない中間
(`knee_swing`) と、参照されなくなった元データが残って 740KB 増えた。小さい
ほうで割ってから 2 本だけ足せば 180KB で済む。

**割る理由**は「止める位置をコードが絶対秒で持たなくて済む」こと。以前は
`THROW_HOLD_AT = 1.5` を持っていて、尺の違うモデルに差し替えると別の場所を指した
(移植したモデルが 25% 速く、振り切ったあとを指して「押しっぱなしなのに手を
振り下ろす」になった)。

`merge_clip.js` はチャンネルの対象を**ノード名で対応付ける**。索引で合わせると、書き出しのたびにノード順が変わった場合に静かに壊れる。

### モーションを足すとき

必要なのは**アニメーションだけ**でメッシュは要らない。ただしボーンの名前と構造が一致していること。

Mixamo なら `Shooter Pack/Ch35_nonPBR.fbx` をアップロードすれば、この骨格にリターゲットされた FBX が返ってくる。**この FBX を消すと Mixamo からモーションを取れなくなる。**

別パック由来のクリップは座標系がずれていることがある (実測で `relaxed_*` が 31°、`sit` も同様)。`animation.ts` が腰の基準を載せ替えて吸収するので手当ては要らないが、**上半身と下半身を同じクリップから取る場合は補正を掛けない** (掛けると逆に捻れる)。

## 武器

| | |
|---|---|
| `convert_gun.py` | FBX の銃 → glb。Principled BSDF の Alpha を 1 に固定する (FBX の透明扱いで消える事故があった) |
| `convert_ak.py` | OBJ の銃 → glb。軸と全長を正規化して、銃口を既存モデルと同じ位置へ揃える |
| `convert_gltf_gun.py` | glTF の銃 → glb。**ボーンを剥がし**、銃身の軸を頂点から自動判定する |
| `convert_casing.py` | 弾のモデルから**弾頭を落として薬莢にする**。長辺を +Y へ立てて実寸に合わせる |

規約は**銃口が -Z、上が +Y**。`convert_ak.py` は銃身の軸を頂点から自動で判定する (最長軸を取り、両端の断面が細いほうを銃口とみなす)。

銃身回りの回転 (roll) までは合わせていないので、そこは調整パネルで詰める。

## テクスチャ

| | |
|---|---|
| `exr2jpg.py` | EXR → JPEG。three は EXR を標準で読めず、法線や粗さに HDR の精度は要らない |
| `desaturate.py` | 彩度を抜く。マテリアル側では色を掛けることしかできず、彩度は下げられない |
| `shrink_glb.js` | glb に埋め込まれた JPEG を縮める |

Poly Haven の素材は `diff` (sRGB) / `nor_gl` / `rough` を使い、`disp` は使わない (頂点を細分化していない平面には効かない)。

## 測る (`measure/`)

目で判断できない値を数字にする。**推測して往復するより速い。**

| | |
|---|---|
| `list_clips.js` | glb のクリップ名と尺 |
| `crouch_size.js` | 姿勢ごとの高さ・幅・頭の位置。箱の寸法を決めるのに使った |
| `stride.js` | その場歩きのクリップから実効速度を歩幅で推定。歩行なら誤差 5% |
| `clip_speed.js` | ルートモーションから移動速度。取り除かれていると 0 が返る |
| `twist.js` | 肩のラインと腰のラインの差 = 上半身のねじれ |
| `tilt.ts` | **上半身の前後の傾き。**素材のクリップと、コードを回した合成後を並べる |
| `tilt_fbx.py` | 同じ定義を FBX に対して。**素材そのものと見比べる** |
| `chest_yaw.js` | クリップごとの背骨チェーンの向き |
| `obj_bounds.py` | OBJ の寸法と、銃身がどの軸か |
| `avg_color.py` | テクスチャの平均色と彩度 |
| `inspect_fbx.py` | FBX の中身 |


## 試写 (`preview/`)

- `reticle.html` … 腰だめの画面の上に、**構えた瞬間に照準が出る所**を印で出す
  (立ち / しゃがみ、距離 4〜100m)。カメラの置き方 (`?cams= ?camy= ?camp=`) を
  変えて、印が 1 点に重なるか・左右で同じかを見る。背面タブでも進む (タイマー駆動)

**部屋に入らずに見る。** 対戦部屋へ入ると席を 1 つ潰すし、見たい場面が来る
まで待つことになる。見たい物だけを立てたページを開く。

`vite` を起こしてから `/tools/preview/<名前>.html`。

| | |
|---|---|
| `lobby` / `loadout` / `score` / `hud` | 画面の部品。対戦の状態は作り物を渡す |
| `icons` | **装備の画面の影絵を作る。** `?model=rifle` で glb を横から白一色に描く。絵 (テクスチャ) は読まない。`icons_sheet.html` で出来た物を並べて見る |
| `water` | 筏の水面と水しぶき。`?eye=near` で寄る、`?eye=drops` で粒に寄る、`?t=0.2` で叩いてからの秒数、`?fx=blood` で血 |
| `weapon` | **武器の構え。** 6 通り (立ち / しゃがみ / 伏せ × 脱力 / 構え) を同時に出す。`?weapon=knife` でナイフ (握りは立ちの 1 組) |
| `shots` | **銃口の煙と着弾。** 金属 (火花) と木 (煙) を撃ち分ける。`?only=metal` / `?only=wood` |
| `leaving` | 試合中に戻るを押したときの板。`?lang=en` |
| `decoy` | **decoy が膨らむ所。** 経過をずらして 4 体並ぶ。`?t=0.6` で全部同じ秒に、`?skin=` で見た目 |
| `blast` | **手榴弾の爆発。** 0.12 / 0.5 / 1.3 秒を横に並べる。`?t=0.4` で全部同じ秒に、`?view=low` で床すれすれから (破片の跳ね)、`?scale=0.2` で E LOCATOR が弾ける大きさ |
| `sensed` | **AWARENESS の気配。** 壁の裏に 2 つ、手前に 1 つ霧を置く。壁越しに見えるか、物に見えないかを見る |
| `locator` | **置かれた E LOCATOR。** 左が自分の物 (光の玉が出る)、右が敵の物。`?shade=1` で日陰 (灯の光が床に落ちるのを見る)、`?off=1` で灯が消えている瞬間 |

`decoy` も**時を止めて 1 枚**。膨らむのは 2 秒しかないので、動かして見ると
速すぎて形を比べられない。見るのは 2 つ — **下から膨らんでいるか** (模型の
原点は腰なので、素直に scale を掛けると腰を中心に伸びて床へめり込む) と、
**平たい台があるか** (よく見れば偽物だと分かる手掛かり)。

`shots` の下地は**明暗が半分ずつ**。煙は灰色なので、暗い壁だけだと「出ていない」
のか「見えていない」のかが分からない。撃った絵は 0.2〜0.5 秒で消えるので、
同じ場所へ撃ち続けて止めずに見る。

`water` は**時を止めて 1 枚描く**。柱 (0.4 秒) と波紋 (1.2 秒) は寿命が 3 倍
違うので、動かして見ると速すぎて比べられない。

`weapon` は**6 枚を同時に出す**。対戦の中の調整パネルは 1 つの姿勢しか映らない
ので、構えを合わせている間に脱力の型が壊れても気づけない。値は 3 組 (立ち /
しゃがみ / 伏せ) で、構えているかどうかは型が変えている — **同じ握りが両方で
成り立つか**を見るために並べてある。右の板で動かすと 6 枚が同時に動き、
`weapon.ts` へ貼れる形で出る。

```sh
# 撮る (WebGPU なので旗が要る)
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --enable-unsafe-webgpu --use-angle=metal \
  --screenshot=/tmp/water.png --window-size=1280,720 --virtual-time-budget=14000 \
  "http://localhost:5199/tools/preview/water.html?eye=near&t=0.1"
```


### 装備の影絵を作り直す

`packages/assets/icons/<id>.png` は `icons` の試写を透明背景で撮った物。模型を差し替えたら撮り直す:

```sh
for m in rifle smg sniper mosin shotgun m9 grenade claymore locator soldier; do
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
    --default-background-color=00000000 --hide-scrollbars --window-size=240,120 \
    --screenshot=packages/assets/icons/$m.png --virtual-time-budget=60000 \
    "http://localhost:5199/tools/preview/icons.html?model=$m"
done
```

`doll` は `&fill` を付ける (面を間引いた模型で、欠けが影絵の穴になって縞模様に抜ける。内側の穴を塗りつぶす)。`rifle`・`mosin`・`sniper` は `&flip` を付ける (模型が逆向きに寝ている)。それでも `rifle` は銃口が左に出たので、撮った後に左右を返してある (装備の画面で他と揃える。銃口は右)。`soldier` は `decoy.png` に名前を変えて置く (人形は兵士の模型そのもの)。`m1911.glb` は形が
数 cm の欠片しか入っていないので、`m1911.png` は `m9.png` の写し。

## 元データの置き場

変換前の FBX / 落としてきたモデル / テクスチャの副産物は `tools/raw/` に置く。
追跡しない (`.gitignore` の 1 行)。`tools/props/` も同じだが、書き出しが毎回読む物 (基地の工具箱 `crate.blend` と
`textures/`) だけは `.gitignore` で除外を外して追跡する — 無いと書き出しが止まる。合計 800MB 以上あり、一度変換したら普段は触らない。

`soldier.json` がどの FBX をどのクリップにしたかを記録しているので、
元データが無くなっても取り直せる — ただし**次の 5 本は既に手元に無い**:

    Rifle Idle.fbx        → relaxed_idle
    Rifle Run.fbx         → relaxed_run
    Stabbing.fbx          → stab
    Running Dive Roll.fbx → roll
    Hit Reaction.fbx      → hit

soldier.glb には焼き込まれているので今は動く。作り直すときはこの 5 本を
Mixamo から取り直す必要がある。1 本足りないまま書き出すと、そのモーションが
静かに消えて素の姿勢 (T ポーズ) が出る。

後から足したクリップ (`salute` `bolt` `sweep` `stand` `stand_front` `throw` `away`
`hard_land` `up_stair` `down_stair` `bump` `crawl_f` `prone_down` `prone_rise` `prone_fire` `prone_reload` `death_front` `death_back`
`knee_relaxed` `knee_ready` `prone_bolt` `knife_idle` `vault` `vault_up` `hang_drop` `hang_climb`
`claymore_windup` `claymore_place` `walk` `walk_unarmed` `crouch_death`) は
`soldier.json` を通さず `merge_clip.js` で 1 本ずつ足してある。FBX は
`tools/raw/` にあるので、単体の glb に変換してから差し替える:

    $BLENDER -b --factory-startup --python tools/convert_character.py -- <1本だけの設定.json>
    bun tools/merge_clip.js packages/assets/models/soldier.glb <単体.glb> <クリップ名> packages/assets/models/soldier.glb

クレイモアの構え `claymore_windup` は本人が作った `tools/raw/setup1_1.fbx` の **2 本目の take**
(`setup1_1.fbx#2`、1.27 秒。1 本目は片膝立ちの揺れのループで未使用)。**素の姿勢が Ch35 と
違う**ので `convert_character.py` で直に写すと腰が 1.6m から始まる (立ちで 60cm 浮く)。
`retarget_clip.py` で世界の向きから焼き直す (腰の高さは元が 1.0m で Ch35 と同じなので
`--hips-from` は要らない)。置く型 `claymore_place` も本人作の `tools/raw/setup2_1.fbx` の
**3 本目の take** (`setup2_1.fbx#3`、0.90 秒。1・2 本目は setup1_1 と同じ物)。構えの最後の
姿勢から始まり、しゃがんだまま終わる (立ち上がりを含まない)。右手は 3 コマ目と 23 コマ目で床に着く。
Game の CLAYMORE_PLACE_RATIO (0.8) は後の方。

    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/claymore_windup.json
    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/claymore_place.json
    for c in claymore_windup claymore_place; do for g in soldier soldier_freya soldier_nanashi; do bun tools/merge_clip.js packages/assets/models/$g.glb $c.glb $c packages/assets/models/$g.glb; done; done

軽い着地の脚 `landing` (2.07 秒。頭 12 コマは空中、12 コマ目で足が着き、16 コマ目で一番沈み、34 コマ目で立つ) は本人が
落とした `tools/raw/Landing.fbx`。**脚だけ使う** (jump_down の下半身。上半身は走りの腕のまま)。足が着く所から流す:

    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/landing.json
    for s in soldier soldier_nanashi soldier_freya soldier_xbot; do bun tools/merge_clip.js packages/assets/models/$s.glb landing.glb landing packages/assets/models/$s.glb --rotation-only --in-place; done

縁にぶら下がったまま横へ移る型 `hang_left` / `hang_right` (1.2 秒で 0.58m) は本人が落とした `tools/raw/BracedHangLeft.fbx` /
`BracedHangRight.fbx`。腰の横の移動は捨てて、位置は soldier が縁に沿って動かす (縁が切れていれば移らない):

    for side in left right; do $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/hang_$side.json; done
    for side in left right; do for s in soldier soldier_nanashi soldier_freya soldier_xbot; do bun tools/merge_clip.js packages/assets/models/$s.glb hang_$side.glb hang_$side packages/assets/models/$s.glb --rotation-only --in-place; done; done

人形に釘付けのまま猫を撫で続ける型 `treat_cat` (8.87 秒、しゃがんだ姿で始まって終わるので繰り返せる。足の向きを合わせた左右反転版) は本人が落とした
`tools/raw/TreatCat.fbx`。しゃがみ込む `trapped` の後に流す。腰の前後の揺れは捨てる:

    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/treat_cat.json
    for s in soldier soldier_nanashi soldier_freya soldier_xbot; do bun tools/merge_clip.js packages/assets/models/$s.glb treat_cat.glb treat_cat packages/assets/models/$s.glb --rotation-only --in-place; done

ローリングの体当たりで後ろへ倒れる型 `hit2back` (1.93 秒、しゃがみから仰向けへ) は本人が落とした `tools/raw/Hit2Back.fbx`。
腰が後ろへ 1.25m 動くので、横の移動だけ捨てて (`--in-place`) その場で倒れる型にする。滑るのはサーバーが決める距離 (0.5m):

    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/hit2back.json
    for s in soldier soldier_nanashi soldier_freya soldier_xbot; do bun tools/merge_clip.js packages/assets/models/$s.glb hit2back.glb hit2back packages/assets/models/$s.glb --rotation-only --in-place; done

猫に釘付けになる型 `trapped` (2.0 秒、立った所からしゃがみ込んで両手を猫へ伸ばす) は本人が落とした
`tools/raw/trapped.fbx` の **5 本目** (他の 4 本は別の型)。素の姿勢が違うので `retarget_clip.py` で焼き直し、
4 つの皮に足す。解けて戻るのは同じ型を逆に流す (animation.ts の playTrappedOut):

    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/trapped.json
    for s in soldier soldier_nanashi soldier_freya soldier_xbot; do bun tools/merge_clip.js packages/assets/models/$s.glb trapped.glb trapped packages/assets/models/$s.glb --rotation-only; done

しゃがんだまま正面から倒される `crouch_death` は本人が Mixamo から Ch35 で落とした `tools/raw/CrouchFrontDeath.fbx`
(72 コマ、しゃがみから後ろへ尻もちをついて仰向け)。Ch35 なので `convert_character.py` で直に写せる:

    $BLENDER -b --factory-startup --python tools/convert_character.py -- tools/crouch_death.json
    for g in soldier soldier_freya soldier_nanashi; do bun tools/merge_clip.js packages/assets/models/$g.glb crouch_death.glb crouch_death packages/assets/models/$g.glb; done

立ち歩き 2 本 (tools/walk.json) は本人作の Mixamo の FBX (`tools/raw/` の RifleStandWalk / BareStandWalk、
2026-10-08)。その場歩きで Ch35 と同じ骨なので直に写せる。本来の速さは接地している足が後ろへ滑る速さの
中央値で測った (animation.ts の WALK_CLIP_SPEED ほか): 長物 1.27 / 手ぶら 0.78 m/s。
しゃがみ歩きはしゃがみ走りの型を遅く流す (同じ時に作った RifleCrouchWalk / BareCrouchWalk は使わない)。

    $BLENDER -b --factory-startup --python tools/convert_character.py -- tools/walk.json
    for c in walk walk_unarmed; do
      bun tools/merge_clip.js packages/assets/models/soldier.glb walk.glb $c packages/assets/models/soldier.glb
      for g in soldier_freya soldier_nanashi; do bun tools/merge_clip.js packages/assets/models/$g.glb walk.glb $c packages/assets/models/$g.glb --rotation-only; done
    done

`knife_idle` (tools/knife_idle.json) と `stab` (tools/stab.json) は **Ch35 ではないキャラで落とした FBX** (背丈が半分、素の姿勢も違う) なので、`convert_character.py` で直に写すと腕が頭の上に上がる。`retarget_clip.py` で世界の向きから焼き直し、腰の高さが半分なので `--hips-from` で既存の型の高さに揃えて足す:

    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/knife_idle.json
    bun tools/merge_clip.js packages/assets/models/soldier.glb knife_idle.glb knife_idle packages/assets/models/soldier.glb --hips-from pistol_aim
    bun tools/merge_clip.js packages/assets/models/soldier.glb stab.glb stab packages/assets/models/soldier.glb --hips-from idle

`lean` (tools/lean.json、覗きながら傾く) も同じで、使うのは 3 本目 (`#3`)。1 本の中で左 (5 コマ目) と右 (13 コマ目) に傾くので、ゲームはその 2 点で止めて使う。しゃがみは `lean_crouch` (tools/lean_crouch.json、1 本、左 4 コマ目 / 右 10 コマ目) で、腰は `--hips-from crouch_idle`。`prone_stab` (tools/prone_knife.json) も同じ。FBX には立ちの刺突 2 本と伏せの 2 本が入っていて、使うのは 4 本目 (`#4`)。腰は `--hips-from prone_fire` で伏せ撃ちの高さに揃える (crawl_f に揃えると 10cm 浮く)。伏せてナイフを構えた姿はこの型の頭の 1 枚を止めて使う。

`vault` (tools/vault.json、窓枠を跳び越える) は Ch35 と同じ体つきの FBX (JumpingOver.fbx、
Mixamo の 41 コマ) なので `convert_character.py` で直に写せる。腰の移動 (前へ 2.06m、
上へ 0.5m) を辿る型 (animation.ts の ROOT_MOTION_CLIPS) なので、3 体とも
`--rotation-only` を**付けずに**入れる (腰の高さは 3 体とも同じ 0.97m):

    $BLENDER -b --factory-startup --python tools/convert_character.py -- tools/vault.json
    for g in soldier soldier_freya soldier_nanashi; do bun tools/merge_clip.js packages/assets/models/$g.glb vault.glb vault packages/assets/models/$g.glb; done

ゲームでは目の前に低い物 (上面が足元から 0.45〜1.2m、上に 1m の隙間、先に
立てる床) がある状態で**前を押しながら** Space (パッドはスティック前 + 転がりのボタン) を押すとこれが出る (止まって押せばしゃがみ)
(soldier.ts の vault / canVaultAhead)。押した瞬間に跳ぶので、しゃがみにも転がりにもならない。
札は要らない。**窓枠は 1.2m より低く置く。** それより高いと壁。

`vault_up` (tools/vault_up.json、RunningJumpUp.fbx、1.0 秒) は同じ入れ方で、枠の先の床が
枠の上面と同じ高さ (差 0.35m 以内) のときに出る — 箱の上や続いている床へ**一段上へ
乗る**。型は 0.9m の段に合わせて焼かれているが乗る物の高さは物ごとに違うので、
腰の上下は型から抜き (animation.ts の VERTICAL_STRIP_CLIPS)、位置のほうを型の
上がり方 (vaultRise) に沿って乗る先まで上げる。

`hang_drop` / `hang_climb` (tools/hang.json、BracedHang.fbx 1.13 秒 / BracedHangToCrouch.fbx
1.17 秒) は縁にぶら下がる。歩いて縁から出て下が 1.6m 以上深ければ、落ちずに `hang_drop` で
縁に手を掛ける (武器は消える)。型は始めから壁向きで回転を持たないので、出た向きから壁向きへ
型の頭 (27%) で 180° 回す (soldier.ts の HANG_TURN_PHASE)。落ち切ったら、その型の最後の 1 枚を
止め絵 (locomotion `hang`) にして待つ。前 (W) で `hang_climb` を流して縁の上に
しゃがみで戻り、Space で手を離して落ちる。位置は型の腰の曲線に沿って動かし、ぶら下がって
いる間は地形の当たりを取らない。壁との距離は apps/mgo/preview/hang.html で測れる
(`?clip=hang_drop&yaw=0&out=0.17&below=1.78`、シークバー付き)。上下は 2 本とも型から抜き、位置を型の腰の
曲線に沿って動かす (soldier.ts の hangMovement)。ぶら下がっている間は地形の当たりを
取らない (梯子と同じ)。

雷電と名無しへは同じ物を `--rotation-only` を足して入れる。`knife_idle` は半身の構えで腰が 90° 横を向いているが、手と頭は他の構えと同じ方を向いているので回してはいけない。ゲームでは立ち止まっても動いても上半身だけ乗せる (2026-10-30 から。前は立ち止まった間だけ全身で使っていて、動くと格好が変わった)。

### 頭を抜いた音 (headshot3.mp3)

2026-10-17 から本人の `tools/raw/HS.mp3` をそのまま使う (加工なし)。下は前の headshot2.mp3 の作り方。

#### 前の音 (headshot2.mp3)

`tools/raw/tin.mp3` (本人の素材、885Hz の金属のリング) から。2026-10-05 に本人と聴き比べて決めた形:

- 再生速度で **+21 半音** (基音 約 2.98kHz)。+12 では「股間を打ったようなコミカルな音」だった。
  +19 で決めた後、2026-10-07 に「もう少し高く」で +21 へ (速さと胴の帯も同じだけ動かす)
- 音程を保ったまま引き伸ばして **1.25 秒** (鳴っている音をもう少し長く)、最後 0.37 秒はフェード (切ると「ブツッ」)
- 基音の帯 (+21 で 2977Hz) を **+7dB**、強めの圧縮で**リングの胴を持ち上げる** (「真ん中の音を強く」= 帯域も時間も)。
  打音の頭は元から天井なので、音量を上げても頭が割れるだけ

```sh
ffmpeg -i tools/raw/tin.mp3 -af "asetrate=161452,aresample=48000,rubberband=tempo=0.2414:pitchq=quality,equalizer=f=2977:t=q:w=2:g=7,acompressor=threshold=-34dB:ratio=12:attack=1:release=200:makeup=16,alimiter=limit=0.95:attack=1:release=50,afade=t=out:st=0.9:d=0.37:curve=qsin" -ar 48000 -ac 2 -b:a 192k packages/assets/audio/headshot2.mp3
```

### 一歩下がる型 (step_back)

構えたまま後ろを押しながら転がりの指 (Space 長押し / ×) で、転がらずに一歩下がる (0.7m、1 秒。立ちもしゃがみも同じ、domain/player/step.ts)。
**下半身だけ**流し、下がっている間は銃を下ろす (上半身は立ちの脱力)。本人が落とした `tools/raw/StepBackward.fbx` (Mixamo のボクシングの
後退り) を `tools/step_back.json` で retarget_clip に通した。型の上半身は拳の構えなので使わない:

    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/step_back.json
    bun tools/merge_clip.js packages/assets/models/soldier.glb step_back.glb step_back packages/assets/models/soldier.glb
    for g in soldier_freya soldier_nanashi soldier_xbot; do bun tools/merge_clip.js packages/assets/models/$g.glb step_back.glb step_back packages/assets/models/$g.glb --rotation-only; done

しゃがんでいる時は `crouch_step_back` (本人の `tools/raw/CrouchBackwards.fbx`、Downloads では ChrouchBackwards.fbx)。
半ばしゃがんだ姿から後ろへ跳んで膝を突く型で、型のままだと 1.16m。膝を突き終わる 1.1 秒 (型の時間) までを流し、速さと移動の倍率で 0.7m・1 秒に合わせる。立ちの型 (0.68m・0.96 秒) も同じく合わせる。
`tools/crouch_step_back.json` を同じ手順で通す。

### 体の glb は dedup を通す (2026-11-02)

Pages は **1 ファイル 25 MiB まで**。型を足し続けて soldier_raiden.glb が 25.11 MiB になった。中身の 8.6MB が
glTF の JSON で、型 100 本 × 骨ごとに accessor と bufferView を 1 つずつ持っていた (4.6 万個)。同じ時刻の列が
大量に重なっているので、まとめると JSON が半分になる:

    npx @gltf-transform/cli dedup packages/assets/models/<体>.glb packages/assets/models/<体>.glb

5 つの皮に通して soldier 17.7 → 12.6 / 雷電 25.1 → 18.2 / 名無し 21.6 → 18.2 / X Bot 8.8 → 6.7 / kome 8.1 → 6.4 MiB。
全部の型の全チャンネル (時刻と値)・メッシュ・骨の束ね方がバイト単位で同じことを確かめてある。
**型の骨の位置・大きさは腰だけ** (`bun tools/strip_bone_moves.js <体>.glb` → prune → dedup)。腰以外の骨の位置と大きさの
軌道は骨の長さを毎コマ書いているだけだった (soldier 12001 本 / 雷電 10451 本 / 名無し 1419 本)。外すと骨の長さは
その体の素の値に戻る。soldier と名無しは頭も爪先も変わらない。**雷電には通さない** — 宿主の骨の長さで動いていて、
外すと雷電本来の骨の長さに戻り (頭 1.487m)、銃の握り (soldier の手で合わせた値) がずれて M9 などが高く付いた
(2026-11-02 本人、雷電だけ戻した)。
**型を足したら (merge_clip / retime_clip --as) もう一度通す。** 通した後は時刻の列を型どうしで分け合うので、
`retime_clip.js` の上書き (--as なし) は「他の型も使っている」で止まる — 速さを変えるなら --as で写しを作る。

### 小物の画像は 512px まで (2026-11-02)

武器・道具の画像を 512px に縮めてある (smg / locator / m1911 / m4 / shotgun / claymore)。画面では数十〜数百 px の物で、
GPU には 1 画素 4 バイトで載るので、E LOCATOR の 4096px 1 枚で 85MB 食っていた (6 つで 229MB → 37MB)。
新しく入れた物も同じく縮める:

    npx @gltf-transform/cli resize <in.glb> <out.glb> --width 512 --height 512

smg.glb は画像が JPEG なのに mimeType が image/png になっていて、resize が寸法を読めずに止まった。
JSON の mimeType を中身に合わせてから通した。

### しゃがんだ敬礼 (salute_crouch)

しゃがんでいる時の敬礼は右手の合図 (本人の `tools/raw/MilitarySignalingCrouch.fbx`、Downloads では
MilitarySignalingChrouch.fbx、5 秒)。`tools/salute_crouch.json` を retarget_clip に通し、4 つの皮へ
(雷電・名無し・X Bot は `--rotation-only`)。使うのは 0.75〜2.55 秒 (手を挙げる → 上げ下げ → 下ろす) で、
**押している間は上げ下げの山 2 つ (1.47 秒と 1.88 秒) の間を回す** (animation.ts の SALUTE_CROUCH_*)。

### CQC の型 (cqc_throw / cqc_miss / cqc_thrown)

本人と Blender で組んだ型 (`tools/raw/cqc.blend`、24fps、70 コマ)。投げる側 `attacker` の
`cqc_throw` と、投げられる側 `victim` の `cqc_thrown` を、骨組みだけ選んで glTF に書き出し
(export_animation_mode=ACTIVE_ACTIONS)、名前を付け直して 3 つの皮に merge した。空振り
`cqc_miss` は cqc.blend の別の action (22 コマ): 左のフックが伸び切る 11 コマまでは投げと同じで、
そこから左手だけ構えへ引き戻す (右手は振らない)。

2026-10-30 から、投げも空振りも出だしは左のフック `cqc_hook` (本人が落とした `tools/raw/Hook.fbx`、
Mixamo、`tools/cqc_hook.json` で retarget_clip に通した)。掛かったらフックの 11/24 秒で投げの型の**同じ時刻**へ
移り (投げの時の流れは前のまま)、掛からなければフックを振り抜いて構えへ戻るまで流す (それが隙。
animation.ts の CQC_HOOK_CUT)。`cqc_miss` は使っていない (フックの型が無い皮だけが使う):

    $BLENDER -b --factory-startup --python tools/retarget_clip.py -- tools/cqc_hook.json
    bun tools/merge_clip.js packages/assets/models/soldier.glb cqc_hook.glb cqc_hook packages/assets/models/soldier.glb
    for g in soldier_freya soldier_nanashi; do bun tools/merge_clip.js packages/assets/models/$g.glb cqc_hook.glb cqc_hook packages/assets/models/$g.glb --rotation-only; done

組むときの道具は `tools/cqc/` (pose.py = 体の向きで骨を回す、legs.py = つま先を床に留めて
脚を解き直す)。元にした素材は Boxing / LightHitToHead / SweepFall (`tools/cqc/*.json` で
retarget_clip に通した)。試写は `apps/mgo/preview/cqc.html` (2 人並べて型の移動も辿る)。
