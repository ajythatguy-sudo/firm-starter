function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/([.$?*|{}()[\]\\/+^])/g, '\\$1') + '=([^;]*)'))
  return match ? decodeURIComponent(match[1]) : null
}

export function getMetaPixelParams(): { fbp: string | null; fbc: string | null } {
  const fbp = readCookie('_fbp')
  let fbc = readCookie('_fbc')
  if (!fbc && typeof window !== 'undefined') {
    try {
      const fbclid = new URLSearchParams(window.location.search).get('fbclid')
      if (fbclid) fbc = `fb.1.${Date.now()}.${fbclid}`
    } catch {

    }
  }
  return { fbp, fbc }
}
