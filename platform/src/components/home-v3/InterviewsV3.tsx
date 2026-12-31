'use client'

import { BRAND } from '@/config/brand'
import PayoutInterviewsCarousel from '@/components/PayoutInterviewsCarousel'

export default function InterviewsV3() {
  return BRAND.publishInterviews ? <PayoutInterviewsCarousel /> : null
}
