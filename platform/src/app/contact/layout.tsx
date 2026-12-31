import type { Metadata } from 'next'
export const metadata: Metadata = {
  title: 'Contact',
  description: 'Get help with a trading account, platform access or billing question.',
  alternates: { canonical: '/contact' },
}
export default function ContentLayout({ children }: { children: React.ReactNode }) {
  return children
}
