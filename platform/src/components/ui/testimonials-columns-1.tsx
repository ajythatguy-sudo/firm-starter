'use client'

import { motion } from 'motion/react'
import { cn } from '@/lib/utils'

export interface Testimonial {
  text: string
  image: string
  name: string
  role: string
}

interface TestimonialsColumnProps {
  className?: string
  testimonials: Testimonial[]

  duration?: number
}

export function TestimonialsColumn({
  className,
  testimonials,
  duration = 10,
}: TestimonialsColumnProps) {
  return (
    <div className={cn('hv3-testi-col', className)}>
      <motion.div
        animate={{ translateY: '-50%' }}
        transition={{
          duration,
          repeat: Infinity,
          ease: 'linear',
          repeatType: 'loop',
        }}
        className="hv3-testi-track"
      >
        { }
        {[...new Array(2)].map((_, dup) => (
          <div className="hv3-testi-group" key={dup} aria-hidden={dup === 1}>
            {testimonials.map(({ text, image, name, role }, i) => (
              <div className="hv3-testi-card" key={`${dup}-${i}`}>
                <p className="hv3-testi-text">{text}</p>
                <div className="hv3-testi-person">
                  { }
                  <img
                    src={image}
                    alt={name}
                    className="hv3-testi-avatar"
                    width={40}
                    height={40}
                    loading="lazy"
                    draggable={false}
                  />
                  <div className="hv3-testi-meta">
                    <span className="hv3-testi-name">{name}</span>
                    <span className="hv3-testi-role">{role}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ))}
      </motion.div>
    </div>
  )
}

export default TestimonialsColumn
