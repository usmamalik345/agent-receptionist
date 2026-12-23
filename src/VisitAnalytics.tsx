import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { Analytics, track } from '@vercel/analytics/react'

/**
 * Vercel Web Analytics pageviews for every route (/, /r/:slug, /app, /dashboard, ...).
 * Pageviews keep only the path, so demo links also send a custom event "demo_open"
 * with { slug, src } (src from ?src=, e.g. facebook; "none" when absent) to show where visits came from.
 */
export function VisitAnalytics() {
  const { pathname, search } = useLocation()
  const lastKey = useRef<string | null>(null)

  useEffect(() => {
    const match = pathname.match(/^\/r\/([^/]+)\/?$/)
    if (!match) return
    const key = pathname + search
    if (lastKey.current === key) return
    lastKey.current = key
    const params = new URLSearchParams(search)
    const src = (params.get('src') || params.get('utm_source') || 'none').slice(0, 64)
    let slug = match[1]
    try { slug = decodeURIComponent(slug) } catch { /* keep raw */ }
    track('demo_open', { slug: slug.slice(0, 64), src })
  }, [pathname, search])

  return <Analytics />
}
