/**
 * キャラの試写の舞台。**床と明かりとカメラだけ。** 体は Character が置く。
 *
 * 描くのは mgo と同じ WebGPURenderer (使えない端末では WebGL2 に落ちる)。明かりは試写用の簡単な物で、
 * mgo の舞台の明かり (world/stage.ts の buildLights) は写していない
 */
import * as THREE from 'three'
import { WebGPURenderer } from 'three/webgpu'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Character } from './character'

export class PreviewStage {
  readonly character = new Character()
  private readonly renderer: WebGPURenderer
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100)
  private readonly controls: OrbitControls
  private readonly timer = new THREE.Timer()
  private readonly resize: ResizeObserver
  private running = true
  private readonly host: HTMLElement

  constructor(host: HTMLElement) {
    this.host = host
    // ?webgl で WebGL2 に落として描く。ヘッドレスの Chrome は WebGPU の絵を撮れない (試写を撮る時に使う)
    this.renderer = new WebGPURenderer({ antialias: true, forceWebGL: new URLSearchParams(location.search).has('webgl') })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.toneMapping = THREE.NeutralToneMapping
    // mgo の試写と同じく明るめに (体の素材が暗い色なので、等倍だと影の中のように沈む)
    this.renderer.toneMappingExposure = 2.4
    host.appendChild(this.renderer.domElement)

    this.scene.background = new THREE.Color(0x1d2229)
    this.scene.add(new THREE.HemisphereLight(0xdfe8f2, 0x4a4f56, 2.2))
    const sun = new THREE.DirectionalLight(0xffffff, 2.6)
    sun.position.set(2, 4, 3)
    this.scene.add(sun)
    // 背中側からの縁の明かり。暗い服の輪郭が背景に溶けないように
    const rim = new THREE.DirectionalLight(0xbcd2ff, 1.4)
    rim.position.set(-2, 2.5, -3)
    this.scene.add(rim)

    // 床。足が埋まっていないか・浮いていないかを見るのに要る
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(3, 48),
      new THREE.MeshStandardMaterial({ color: 0x4a525d, roughness: 0.95 }),
    )
    floor.rotation.x = -Math.PI / 2
    this.scene.add(floor)
    this.scene.add(this.character.object)

    // 体の正面 (+Z) の斜め前から、全身が収まる距離で。ドラッグで回せる
    this.camera.position.set(2.2, 1.6, 4.6)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.target.set(0, 0.85, 0)
    this.controls.enableDamping = true
    this.controls.minDistance = 1
    this.controls.maxDistance = 8
    this.controls.update()

    this.resize = new ResizeObserver(() => this.fit())
    this.resize.observe(host)
    this.fit()
    void this.start()
  }

  dispose(): void {
    this.running = false
    this.resize.disconnect()
    this.controls.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  private async start(): Promise<void> {
    await this.renderer.init()
    const frame = () => {
      if (!this.running) return
      this.timer.update()
      const dt = Math.min(this.timer.getDelta(), 0.1)
      this.character.update(dt)
      this.controls.update()
      this.renderer.render(this.scene, this.camera)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }

  private fit(): void {
    const { clientWidth: w, clientHeight: h } = this.host
    if (w === 0 || h === 0) return
    this.renderer.setSize(w, h, false)
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }
}
