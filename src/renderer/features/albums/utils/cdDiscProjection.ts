export interface CdDiscPose {
  readonly cx: number
  readonly cy: number
  readonly scale: number
  readonly rotation: Readonly<{ x: number; y: number; z: number }>
  readonly hover: Readonly<{ x: number; y: number }>
}

export interface CdDiscProjection {
  readonly scale: number
  readonly bounds: Readonly<{ left: number; top: number; width: number; height: number }>
  project(degrees: number, radius: number): { x: number; y: number; scale: number }
}

/** A stage-owned snapshot of the two flattened planes, without bass vibration.
 * Disc: X -> Y -> Z -> perspective; hover: Y -> X -> perspective;
 * slot: translate and scale. Coordinates are relative to the stage.
 */
export function createCdDiscProjection(pose: CdDiscPose): CdDiscProjection {
  const radians = Math.PI / 180
  const cx = Math.cos(pose.rotation.x * radians),
    sx = Math.sin(pose.rotation.x * radians)
  const cy = Math.cos(pose.rotation.y * radians),
    sy = Math.sin(pose.rotation.y * radians)
  const cz = Math.cos(pose.rotation.z * radians),
    sz = Math.sin(pose.rotation.z * radians)
  const chx = Math.cos(pose.hover.x * radians),
    shx = Math.sin(pose.hover.x * radians)
  const chy = Math.cos(pose.hover.y * radians),
    shy = Math.sin(pose.hover.y * radians)
  // Capture primitive values so later pose mutations cannot change this snapshot.
  const { cx: centerX, cy: centerY, scale } = pose
  const point = (x: number, y: number) => {
    const discX = x * cy + y * sx * sy
    const discY = y * cx
    const discZ = -x * sy + y * sx * cy
    const discZoom = 1 / (1 - discZ / 1100)
    const flatX = (discX * cz - discY * sz) * discZoom
    const flatY = (discX * sz + discY * cz) * discZoom
    const hoverZ = flatY * shx - flatX * shy * chx
    const hoverZoom = 1 / (1 - hoverZ / 1100)
    return {
      x: centerX + flatX * chy * hoverZoom * scale,
      y: centerY + (flatY * chx + flatX * shy * shx) * hoverZoom * scale,
      scale: discZoom * hoverZoom,
    }
  }
  // getBoundingClientRect of the disc plane used its square border box, not its
  // circular contour. Keep that same avoidance footprint without reading DOM.
  const corners = [point(-200, -200), point(200, -200), point(200, 200), point(-200, 200)]
  const left = Math.min(...corners.map((corner) => corner.x))
  const top = Math.min(...corners.map((corner) => corner.y))
  return {
    scale,
    bounds: {
      left,
      top,
      width: Math.max(...corners.map((corner) => corner.x)) - left,
      height: Math.max(...corners.map((corner) => corner.y)) - top,
    },
    project(degrees, radius) {
      const angle = degrees * radians
      return point(Math.sin(angle) * radius, -Math.cos(angle) * radius)
    },
  }
}
