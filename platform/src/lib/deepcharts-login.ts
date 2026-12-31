import { updateUser } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'

const LOGIN_URL = process.env.DEEPCHARTS_LOGIN_URL || ''

export async function checkDeepChartsLogin(
  username: string,
  password: string,
): Promise<'works' | 'failed' | 'unknown'> {
  try {
    if (!LOGIN_URL.startsWith('https://')) return 'unknown'
    const g = await fetch(LOGIN_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      cache: 'no-store',
    })
    const setCookies =
      typeof (g.headers as any).getSetCookie === 'function'
        ? (g.headers as any).getSetCookie()
        : g.headers.get('set-cookie')
          ? [g.headers.get('set-cookie') as string]
          : []
    const cookies = setCookies.map((c: string) => c.split(';')[0]).join('; ')
    const html = await g.text()
    const tok = html.match(/__RequestVerificationToken[^>]*value="([^"]*)"/)?.[1] || ''
    if (!tok) return 'unknown'

    const body = new URLSearchParams({
      'Input.Username': username,
      'Input.Password': password,
      'Input.RememberMe': 'false',
      __RequestVerificationToken: tok,
    })
    const p = await fetch(LOGIN_URL, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookies,
      },
      body: body.toString(),
      cache: 'no-store',
    })
    if (p.status === 302) return 'works'
    if (p.status === 200) return 'failed'
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

type TradingUser = {
  id: string
  email: string
  volumetricaUserId?: string | null
  volumetricaPassword?: string | null
}

export async function ensureLiveTradingPassword(
  user: TradingUser,
): Promise<{ password: string | null; healed: boolean }> {
  const stored = user.volumetricaPassword ?? null

  if (!user.volumetricaUserId) return { password: stored, healed: false }

  if (!stored) {
    const r = await volumetrica.resetUserPassword(user.volumetricaUserId, user.email)
    if (r.success && r.data?.password) {
      await updateUser(user.id, { volumetricaPassword: r.data.password } as any).catch((e: any) =>
        console.error('[deepcharts] persist after mint failed (non-fatal):', e?.message),
      )
      return { password: r.data.password, healed: true }
    }
    return { password: null, healed: false }
  }

  const status = await checkDeepChartsLogin(user.email, stored)
  if (status !== 'failed') return { password: stored, healed: false }

  console.log("[deepcharts] stored password DEAD for [lib/deepcharts-login.ts:80]")
  const r = await volumetrica.resetUserPassword(user.volumetricaUserId, user.email)
  if (r.success && r.data?.password) {
    await updateUser(user.id, { volumetricaPassword: r.data.password } as any).catch((e: any) =>
      console.error('[deepcharts] persist after heal failed (non-fatal):', e?.message),
    )
    return { password: r.data.password, healed: true }
  }

  console.error("[deepcharts] heal reset failed for [lib/deepcharts-login.ts:89]")
  return { password: stored, healed: false }
}
