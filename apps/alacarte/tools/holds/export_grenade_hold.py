"""
手榴弾の持ち方 (右手の骨から見た、手榴弾の模型の置き場所) を、Blender の見本から書き出す。

    $BLENDER -b tools/raw/hangfixing.blend --python apps/alacarte/tools/holds/export_grenade_hold.py -- <ROOT> [--check]

ROOT はリポジトリの根元。apps/alacarte/src/presentation/scene/grenadeHold.generated.ts を書く (--check は書かずに、違えば止める)。

--- 見本 ---
Soldier の骨格の右手の骨 (mixamorig:RightHand) に骨で親付けした `grenade_hold` (手榴弾の模型の写し)。
握る型 (idle_grenade・crouch_idle_grenade・crawl_f_grenade) は右手の指が同じ形なので、持ち方は 1 つで足りる。

--- 根元の tools/holds/export_holds.py と同じ考え ---
原点を信じない。ゲームの模型 (packages/assets/models/grenade.glb) を読み込み、見本の形と突き合わせて
「ゲームの模型の原点が、見本ではどこにあるか」を出し、それを手から見た値にする。最後に出した値で模型を置き直し、
見本と形が重なるかを確かめる (重ならなければ止める)。

違う所: 手の骨の大きさを書き換えない。alacarte の soldier は Blender とゲームで手の骨の大きさが同じ (0.01、2026-12-31 に試写で測った)。

.blend は読むだけ。保存しない
"""
import bpy, sys, os, math
from mathutils import Matrix, Vector, Quaternion

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ROOT = argv[0]
CHECK = '--check' in argv
OUT = os.path.join(ROOT, 'apps/alacarte/src/presentation/scene/grenadeHold.generated.ts')
MODEL = os.path.join(ROOT, 'packages/assets/models/grenade.glb')
SAMPLE, ARMATURE, BONE = 'grenade_hold', 'Soldier', 'mixamorig:RightHand'
TOLERANCE = 0.002
# glTF (Y 上) → Blender (Z 上) の向きの差。ゲームの値は Blender の値にこれを右から掛けた物 (export_holds.py と同じ)
TO_GAME = Quaternion((math.sqrt(0.5), math.sqrt(0.5), 0, 0))


def fail(msg):
    print('HOLD! ' + msg)
    raise SystemExit(1)


def box(pts):
    return Vector([min(p[i] for p in pts) for i in range(3)]), Vector([max(p[i] for p in pts) for i in range(3)])


def model_points(path):
    """ゲームの模型の頂点 (模型の原点から、Blender の向き)。読み込んで測り、消す"""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    added = [o for o in bpy.data.objects if o not in before]
    bpy.context.view_layer.update()
    pts = [o.matrix_world @ v.co for o in added if o.type == 'MESH' for v in o.data.vertices]
    for o in added:
        bpy.data.objects.remove(o, do_unlink=True)
    return pts


obj = bpy.data.objects.get(SAMPLE)
arm = bpy.data.objects.get(ARMATURE)
if not obj or not arm or obj.parent != arm or obj.parent_type != 'BONE' or obj.parent_bone != BONE:
    fail(f'見本が無い: {SAMPLE} を {ARMATURE} の {BONE} に骨で親付けする')
bpy.context.view_layer.update()
hand = arm.matrix_world @ arm.pose.bones[BONE].matrix
rel = hand.inverted() @ obj.matrix_world
model = model_points(MODEL)
local = [v.co.copy() for v in obj.data.vertices]
(lo, hi), (mlo, mhi) = box(local), box(model)
if max(abs((hi - lo)[i] - (mhi - mlo)[i]) for i in range(3)) > 1e-4:
    fail('見本の形がゲームの模型と違う (写しを grenade.glb から取り直す)')
at = rel @ Matrix.Translation(lo - mlo)
loc, rot, scl = at.decompose()
placed = hand @ Matrix.LocRotScale(loc, rot, scl)
a_lo, a_hi = box([placed @ p for p in model])
b_lo, b_hi = box([obj.matrix_world @ v for v in local])
err = max(max(abs(a_lo[i] - b_lo[i]), abs(a_hi[i] - b_hi[i])) for i in range(3))
if err > TOLERANCE:
    fail(f'置き直した模型が見本と {err * 100:.1f}cm ずれる')
q = rot @ TO_GAME
pos = ', '.join(f'{x:.4f}' for x in loc)
quat = ', '.join(f'{x:.5f}' for x in (q.x, q.y, q.z, q.w))
text = (
    '// **書き出した物。手で直さない。** apps/alacarte/tools/holds/export_grenade_hold.py が\n'
    '// tools/raw/hangfixing.blend の見本 (Soldier の右手に付けた grenade_hold) から作る\n'
    '/** 手榴弾の持ち方 (右手の骨の空間での、手榴弾の模型の置き場所)。握る型は立ち・しゃがみ・伏せで指が同じなので 1 つ */\n'
    f'export const GRENADE_HOLD = {{ position: [{pos}], quaternion: [{quat}], scale: {scl[0]:.2f} }} as const\n'
)
old = open(OUT).read() if os.path.exists(OUT) else None
if CHECK:
    if old != text:
        fail('書き出した値と違う (見本が変わった)。書き出し直す')
    print('HOLD 変わっていない')
else:
    open(OUT, 'w').write(text)
    print(f'HOLD 書いた: {OUT} (置き直しの誤差 {err * 1000:.2f}mm)')
