import HomeV4 from '@/components/home-v4/HomeV4'
import { BRAND } from '@/config/brand'
import { getLifetimePayoutTotalUsd } from '@/lib/db'

export const revalidate = 86400

export default async function HomePage() {
  const lifetimePayoutsUsd = BRAND.publishPayoutTotals ? await getLifetimePayoutTotalUsd() : 0
  return <HomeV4 lifetimePayoutsUsd={lifetimePayoutsUsd} />
}
