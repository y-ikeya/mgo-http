# alacarte のステージを書き出す。**見た目の glb と、固い物の事実の json。**
#
#   /Applications/Blender.app/Contents/MacOS/Blender -b tools/raw/stage_practice.blend --python apps/alacarte/tools/stage/export_stage.py
#
# 書き出し先は apps/alacarte/public/stages/<名前>.glb・<名前>.json (名前は blend の名前から stage_ を外した物)。
# mgo の tools/export_stage.py は共有の packages/assets へ書くので使わない。名前の札は mgo と同じ:
#   concrete_ (ほか mgo の素材の札)  固い物。箱か坂 (楔)
#   ladder_                           梯子。固い物にはしない (裏の壁が止める)
#   meta_baseBlue                     湧く所 (空の物)
#
# 座標は three (Y が上) へ直し、**縦の軸まわりに 180° 回す**: Blender の (x, y, z) → three の (-x, z, y)。
# Blender で +Y (奥) を向いて湧くと、試写の向き 0 (+z) を向いて始まる (右は -x で、試写の右と同じ)。
# 見た目の glb は glTF の決まり (x, z, -y) で出るので、試写がステージを 180° 回して置く (previewStage.ts)。
#
# 坂の見分け: 上の面が平らでない物。上の面が一番低い所から一番高い所へ、x か z に沿って直線で上がるとする (楔)。
import bpy
import json
import os
import sys

root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..'))
name = os.path.splitext(os.path.basename(bpy.data.filepath))[0]
if name.startswith('stage_'):
    name = name[len('stage_'):]
out_dir = os.path.join(root, 'apps', 'alacarte', 'public', 'stages')
os.makedirs(out_dir, exist_ok=True)

SOLID_TAGS = ('concrete_', 'metal_', 'brick_', 'wood_', 'sand_')


def three(v):
    """Blender の点 → three (縦の軸まわりに 180° 回す)"""
    return (-v.x, v.z, v.y)


def rounded(p):
    return [round(c, 3) for c in p]


solids, ladders, spawn = [], [], None
for obj in bpy.context.scene.objects:
    if obj.hide_render:
        continue
    if obj.type == 'EMPTY' and obj.name.startswith('meta_base'):
        p = three(obj.matrix_world.translation)
        spawn = {'x': round(p[0], 3), 'y': round(p[1], 3), 'z': round(p[2], 3), 'facing': 0}
        continue
    if obj.type != 'MESH':
        continue
    pts = [three(obj.matrix_world @ v.co) for v in obj.data.vertices]
    lo = [min(p[k] for p in pts) for k in range(3)]
    hi = [max(p[k] for p in pts) for k in range(3)]
    entry = {'name': obj.name, 'min': rounded(lo), 'max': rounded(hi)}
    if 'ladder_' in obj.name:
        ladders.append(entry)
        continue
    if not obj.name.startswith(SOLID_TAGS):
        print(f'  札の無い物は飛ばす: {obj.name}')
        continue
    # 上の面が平らでなければ坂。一番高い点が寄っている側へ上がる
    top = [p for p in pts if p[1] > hi[1] - 1e-3]
    span_x = max(p[0] for p in top) - min(p[0] for p in top)
    span_z = max(p[2] for p in top) - min(p[2] for p in top)
    full_x, full_z = hi[0] - lo[0], hi[2] - lo[2]
    if span_z < full_z - 1e-3:
        entry['slope'] = {'axis': 'z', 'dir': 1 if min(p[2] for p in top) > lo[2] + 1e-3 else -1}
    elif span_x < full_x - 1e-3:
        entry['slope'] = {'axis': 'x', 'dir': 1 if min(p[0] for p in top) > lo[0] + 1e-3 else -1}
    solids.append(entry)

if spawn is None:
    spawn = {'x': 0, 'y': 0, 'z': 0, 'facing': 0}
json_path = os.path.join(out_dir, f'{name}.json')
with open(json_path, 'w') as f:
    json.dump({'solids': solids, 'ladders': ladders, 'spawn': spawn}, f, ensure_ascii=False, indent=0)
print(f'固い物 {len(solids)} (坂 {sum(1 for s in solids if "slope" in s)})・梯子 {len(ladders)} → {json_path}')

# 見た目。meta_ の空の物は出さない
for o in bpy.context.scene.objects:
    o.select_set(o.type == 'MESH' and not o.hide_render)
glb_path = os.path.join(out_dir, f'{name}.glb')
bpy.ops.export_scene.gltf(filepath=glb_path, use_selection=True, export_yup=True, export_apply=True, export_materials='EXPORT')
print(f'見た目 → {glb_path} ({os.path.getsize(glb_path) / 1e3:.0f}KB)')
