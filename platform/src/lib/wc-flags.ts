export function isWcVisible(): boolean {
  return process.env.NEXT_PUBLIC_WEALTHCHARTS_ENABLED === 'true'
}

export function isWcSelectable(): boolean {
  return process.env.NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED === 'true'
}

export function isWcComingSoon(): boolean {
  return isWcVisible() && !isWcSelectable()
}
