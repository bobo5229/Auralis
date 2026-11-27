/** Shared by shell and player-bar island measurements; matches the CSS width cap. */
export const MODERN_PLAYER_BAR_MAX_WIDTH_PX = 760

export const MODERN_PLAYER_BAR_UTILITIES_OVERFLOW_MAX_PX = 640

// The centered transport now includes both clocks. Allow room for it, two
// equal side columns of at least 168px, and the row's insets and gutters.
export const DOCKED_PLAYER_BAR_UTILITIES_OVERFLOW_BELOW_PX = 640

export function shouldOverflowDockedUtilities(inlineSizePx: number): boolean {
  return inlineSizePx < DOCKED_PLAYER_BAR_UTILITIES_OVERFLOW_BELOW_PX
}

export function shouldOverflowModernUtilities(islandInlineSizePx: number): boolean {
  return islandInlineSizePx <= MODERN_PLAYER_BAR_UTILITIES_OVERFLOW_MAX_PX
}
