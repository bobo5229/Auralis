import type { CdStageNode } from './cdStageResources'

type DiscDepthNode = Pick<CdStageNode, 'sidewall' | 'shadow' | 'shadowPath' | 'sidewallBands'>

/** Project the shallow cylinder and its cast shadow in the disc's 400px coordinate space. */
export function cdDiscDepthProjection(x: number, y: number, z: number) {
  const radians = Math.PI / 180
  const cx = Math.cos(x * radians),
    sx = Math.sin(x * radians)
  const cy = Math.cos(y * radians),
    sy = Math.sin(y * radians)
  const cz = Math.cos(z * radians),
    sz = Math.sin(z * radians)
  // Project an actual shallow cylinder with the same X -> Y -> Z -> perspective
  // transform as the face. Only camera-facing walls are drawn, never the far rim.
  const project = (angle: number, depth: number): string => {
    const px = Math.cos(angle) * 200
    const py = Math.sin(angle) * 200
    const ry = py * cx + depth * sx
    const rz = py * sx - depth * cx
    const rx = px * cy + rz * sy
    const zoom = 1100 / (1100 - (-px * sy + rz * cy))
    return `${(200 + (rx * cz - ry * sz) * zoom).toFixed(3)},${(200 + (rx * sz + ry * cz) * zoom).toFixed(3)}`
  }
  const depths = [0, 0.7, 3.4, 4.2]
  const paths = ['', '', '']
  const amplitude = Math.hypot(sy, sx * cy)
  // Cast the rotated rim onto a fixed plane behind all allowed disc poses.
  // A fixed upper-left light produces down-right rays; this is not a tilted
  // drop-shadow of the whole group (which would also shadow lyrics/the wave).
  const groundDepth = 240
  const groundZoom = 1100 / (1100 + groundDepth)
  const shadowPoints = Array.from({ length: 128 }, (_, index) => {
    const angle = (index / 128) * Math.PI * 2
    const px = Math.cos(angle) * 200
    const py = Math.sin(angle) * 200
    const rx = px * cy + py * sx * sy
    const ry = py * cx
    const depth = -px * sy + py * sx * cy
    const distance = groundDepth + depth
    const shadowX = 200 + (rx * cz - ry * sz + distance * 0.18) * groundZoom
    const shadowY = 200 + (rx * sz + ry * cz + distance * 0.25) * groundZoom
    return `${shadowX.toFixed(3)},${shadowY.toFixed(3)}`
  })
  if (amplitude > 200 / 1100) {
    const center = Math.atan2(sx * cy, -sy)
    const halfArc = Math.acos(200 / (1100 * amplitude))
    const angles = Array.from({ length: 65 }, (_, i) => center - halfArc + (i / 64) * halfArc * 2)
    for (let band = 0; band < paths.length; band++) {
      const front = angles.map((angle) => project(angle, depths[band]))
      const back = angles.map((angle) => project(angle, depths[band + 1])).reverse()
      paths[band] = `M${front.join('L')}L${back.join('L')}Z`
    }
  }
  return {
    bands: paths,
    shadowPath: `M${shadowPoints.join('L')}Z`,
    shadowBlur: 9 + amplitude * 5,
  }
}

export function renderCdDiscDepth(
  node: DiscDepthNode,
  x: number,
  y: number,
  z: number,
  visible: number,
): void {
  if (!node.sidewall || !node.shadow || !node.shadowPath || !node.sidewallBands) return
  node.sidewall.style.opacity = String(visible)
  node.shadow.style.opacity = String(visible * 0.12)
  if (!visible) return
  const projection = cdDiscDepthProjection(x, y, z)
  node.shadowPath.setAttribute('d', projection.shadowPath)
  node.shadow.style.filter = `blur(${projection.shadowBlur.toFixed(2)}px)`
  node.sidewallBands.forEach((band, index) => band.setAttribute('d', projection.bands[index]))
}
