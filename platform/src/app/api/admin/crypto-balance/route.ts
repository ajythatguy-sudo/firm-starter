import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { getWalletAddress } from '@/lib/crypto-payments'

export const dynamic = 'force-dynamic'

const API_KEY = process.env.ETHERSCAN_API_KEY || ''
if (!API_KEY && process.env.NODE_ENV === 'production') {
  console.warn('[admin/crypto-balance] ETHERSCAN_API_KEY not set — balance reads will fail in production')
}

const TOKENS = {
  ethereum: {
    usdt: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  },
  polygon: {
    usdt: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
    usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
  },
}

async function getTokenBalance(wallet: string, chainId: number, contractAddress: string): Promise<number> {
  try {
    const url = `https://api.etherscan.io/v2/api?chainid=${chainId}&module=account&action=tokenbalance&contractaddress=${contractAddress}&address=${wallet}&tag=latest&apikey=${API_KEY}`
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    const data = await res.json()
    if (data.status === '1' && data.result) {

      return Number(data.result) / 1e6
    }
    return 0
  } catch {
    return 0
  }
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const wallet = getWalletAddress()

    const [ethUsdt, ethUsdc, polyUsdt, polyUsdc] = await Promise.all([
      getTokenBalance(wallet, 1, TOKENS.ethereum.usdt),
      getTokenBalance(wallet, 1, TOKENS.ethereum.usdc),
      getTokenBalance(wallet, 137, TOKENS.polygon.usdt),
      getTokenBalance(wallet, 137, TOKENS.polygon.usdc),
    ])

    const totalUsd = ethUsdt + ethUsdc + polyUsdt + polyUsdc

    return NextResponse.json({
      wallet,
      ethereum: { usdt: ethUsdt, usdc: ethUsdc },
      polygon: { usdt: polyUsdt, usdc: polyUsdc },
      totalUsd,
    })
  } catch (error: any) {
    console.error('[Admin CryptoBalance] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch balances' }, { status: 500 })
  }
}
