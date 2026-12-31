import { BRAND } from '@/config/brand'
import { MetadataRoute } from 'next'

const siteUrl = process.env.NEXT_PUBLIC_APP_URL || BRAND.siteUrl

export default function robots(): MetadataRoute.Robots {
  if (!BRAND.indexSite) return { rules: { userAgent: '*', disallow: '/' } }
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/api/',
        '/dashboard/',
        '/admin/',
        '/login',
        '/register',
        '/verify-email',
        '/reset-password',
        '/forgot-password',
        '/certificate',
      ],
    },
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  }
}
