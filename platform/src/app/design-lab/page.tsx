import type { Metadata } from 'next'
import DesignLab from './DesignLab'
import './design-lab.css'

export const metadata: Metadata = {
  title: 'Design Lab',
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

export default function DesignLabPage() {
  return <DesignLab />
}
