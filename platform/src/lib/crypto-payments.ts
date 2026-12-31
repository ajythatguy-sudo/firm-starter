import { PRODUCTS } from './stripe'


export function getWalletAddress(): string {
  const addr = process.env.CRYPTO_WALLET_ADDRESS
  if (addr) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) {
      throw new Error('CRYPTO_WALLET_ADDRESS is not a valid 0x-prefixed 40-char hex address')
    }
    return addr
  }
  throw new Error('CRYPTO_WALLET_ADDRESS is not configured')
}

const TOKEN_CONTRACTS: Record<string, Record<string, string>> = {
  ethereum: {
    usdt: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  },
  polygon: {
    usdt: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
    usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
  },
}

const TOKEN_DECIMALS = 6

const AMOUNT_TOLERANCE_USD = 2

export interface VerificationResult {
  verified: boolean
  confirmations: number
  reason?: string
  actualAmount?: number
}

function getApiBaseUrl(network: string): string {
  const chainId = network === 'polygon' ? 137 : 1
  return `https://api.etherscan.io/v2/api?chainid=${chainId}`
}

function getApiKey(): string {
  return process.env.ETHERSCAN_API_KEY || ''
}

export async function verifyTokenTransfer(
  txHash: string,
  expectedAddress: string,
  expectedAmountUsd: number,
  cryptoType: string,
  network: string
): Promise<VerificationResult> {
  const apiBase = getApiBaseUrl(network)
  const apiKey = getApiKey()
  const tokenContract = TOKEN_CONTRACTS[network]?.[cryptoType]

  if (!tokenContract) {
    return { verified: false, confirmations: 0, reason: `Unsupported token ${cryptoType} on ${network}` }
  }

  const expectedAddrLower = expectedAddress.toLowerCase()
  const contractLower = tokenContract.toLowerCase()
  const txHashLower = txHash.toLowerCase()

  try {

    const url = `${apiBase}&module=account&action=tokentx&contractaddress=${tokenContract}&address=${expectedAddress}&page=1&offset=50&startblock=0&endblock=99999999&sort=desc&apikey=${apiKey}`
    console.log("[CryptoVerify] Fetching token transfers for [lib/crypto-payments.ts:68]")
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    const data = await res.json()

    console.log(`[CryptoVerify] tokentx response: status=${data.status}, message=${data.message}, results=${Array.isArray(data.result) ? data.result.length : typeof data.result}`)

    if (data.status === '0') {

      if (data.message === 'No transactions found') {
        return { verified: false, confirmations: 0, reason: 'No token transfers found for this address yet. Transaction may not be confirmed.' }
      }
      return { verified: false, confirmations: 0, reason: `Etherscan: ${data.result || data.message}` }
    }

    if (!Array.isArray(data.result)) {
      return { verified: false, confirmations: 0, reason: 'Unexpected response from Etherscan' }
    }

    const transfer = data.result.find((tx: any) =>
      tx.hash?.toLowerCase() === txHashLower &&
      tx.to?.toLowerCase() === expectedAddrLower &&
      tx.contractAddress?.toLowerCase() === contractLower
    )

    if (!transfer) {

      const anyMatch = data.result.find((tx: any) => tx.hash?.toLowerCase() === txHashLower)
      if (anyMatch) {
        return { verified: false, confirmations: 1, reason: `Transaction found but recipient is ${anyMatch.to}, not ${expectedAddress}` }
      }
      return { verified: false, confirmations: 0, reason: 'Transaction not found in recent transfers. It may not be confirmed yet — please wait and retry.' }
    }

    const decimals = parseInt(transfer.tokenDecimal || '6')
    const actualAmount = Number(transfer.value) / Math.pow(10, decimals)

    console.log(`[CryptoVerify] Found transfer: $${actualAmount.toFixed(2)} ${cryptoType.toUpperCase()}, confirmations=${transfer.confirmations}, blockNumber=${transfer.blockNumber}`)

    const minAccepted = expectedAmountUsd - AMOUNT_TOLERANCE_USD
    if (actualAmount < minAccepted) {
      return {
        verified: false,
        confirmations: parseInt(transfer.confirmations || '1'),
        actualAmount,
        reason: `Amount $${actualAmount.toFixed(2)} is below minimum $${minAccepted.toFixed(2)} (expected $${expectedAmountUsd.toFixed(2)})`,
      }
    }

    const confirmations = parseInt(transfer.confirmations || '1')

    return {
      verified: true,
      confirmations,
      actualAmount,
    }
  } catch (error: any) {
    console.error(`[CryptoVerify] Error verifying tx ${txHash} on ${network}:`, error)
    return { verified: false, confirmations: 0, reason: `Verification error: ${error.message}` }
  }
}

export async function verifyTransaction(params: {
  txHash: string
  cryptoType: string
  expectedAmountUsd: number
  network: string
}): Promise<VerificationResult> {
  const { txHash, cryptoType, expectedAmountUsd, network } = params

  if (!txHash || !txHash.startsWith('0x') || txHash.length !== 66) {
    return { verified: false, confirmations: 0, reason: 'Invalid transaction hash format' }
  }

  if (!['usdt', 'usdc'].includes(cryptoType)) {
    return { verified: false, confirmations: 0, reason: `Unsupported crypto type: ${cryptoType}` }
  }

  if (!['ethereum', 'polygon'].includes(network)) {
    return { verified: false, confirmations: 0, reason: `Unsupported network: ${network}` }
  }

  const walletAddress = getWalletAddress()
  return verifyTokenTransfer(txHash, walletAddress, expectedAmountUsd, cryptoType, network)
}

export const ACTIVATION_FEE_USD = 129

export function getOneTimePrice(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant',
  hasAffiliate: boolean,
  customDiscountRate?: number | null,
  accountStyle: 'track' | 'street' = 'track'
): number {
  const product = getProductBySize(sizeKey, billingStyle, accountStyle)
  let priceUsd = product.priceMonthly / 100

  if (hasAffiliate) {
    const discountRate = getEffectiveDiscountRate(billingStyle, customDiscountRate)
    priceUsd = Math.round(priceUsd * (1 - discountRate) * 100) / 100
  }

  return priceUsd
}

export function getEffectiveDiscountRate(
  billingStyle: 'standard' | 'activation' | 'instant',
  customDiscountRate?: number | null
): number {

  if (billingStyle === 'instant') return 0.10
  return customDiscountRate != null
    ? customDiscountRate
    : (billingStyle === 'activation' ? 0.35 : 0.10)
}

function getProductBySize(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant' = 'standard',
  accountStyle: 'track' | 'street' = 'track'
) {

  if (billingStyle === 'instant') {
    if (sizeKey === '150k') return PRODUCTS.INSTANT_FUNDED_150K
    if (sizeKey === '100k') return PRODUCTS.INSTANT_FUNDED_100K
    if (sizeKey === '25k') return PRODUCTS.INSTANT_FUNDED_25K
    return PRODUCTS.INSTANT_FUNDED_50K
  }
  if (accountStyle === 'street') {
    if (sizeKey === '150k') return PRODUCTS.STREET_150K
    if (sizeKey === '100k') return PRODUCTS.STREET_100K
    if (sizeKey === '25k') return PRODUCTS.STREET_25K
    return PRODUCTS.STREET_50K
  }
  if (billingStyle === 'activation') {

    if (sizeKey === '150k') return PRODUCTS.ACTIVATION_150K
    return sizeKey === '100k' ? PRODUCTS.ACTIVATION_100K : PRODUCTS.ACTIVATION_50K
  }
  if (sizeKey === '150k') return PRODUCTS.STANDARD_150K
  if (sizeKey === '100k') return PRODUCTS.STANDARD_100K
  if (sizeKey === '25k') return PRODUCTS.STANDARD_25K
  return PRODUCTS.STANDARD_50K
}

export interface CartItem {
  accountSize: string
  billingStyle: 'standard' | 'activation' | 'instant'

  accountStyle?: 'track' | 'street'

  paidUsd?: number
}

export function computeCartTotal(
  items: CartItem[],
  hasDiscount: boolean,
  customDiscountRate?: number | null,

  freeCheapestCount: number = 0,
): { perItemUsd: number[]; totalUsd: number } {
  const perItemUsd = items.map(it =>
    getOneTimePrice(
      it.accountSize,
      it.billingStyle,
      hasDiscount,
      customDiscountRate ?? null,
      it.accountStyle ?? 'track',
    ),
  )

  const freeCount = Math.max(0, Math.min(Math.floor(freeCheapestCount), perItemUsd.length))
  if (freeCount > 0) {
    const cheapestFirst = perItemUsd
      .map((usd, idx) => ({ usd, idx }))
      .sort((a, b) => a.usd - b.usd)
    for (let k = 0; k < freeCount; k++) {
      perItemUsd[cheapestFirst[k].idx] = 0
    }
  }
  const totalUsd = perItemUsd.reduce((sum, p) => sum + p, 0)
  return {
    perItemUsd,

    totalUsd: Math.round(totalUsd * 100) / 100,
  }
}

export function getProductType(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant'
): string {
  if (billingStyle === 'instant') {
    if (sizeKey === '150k') return 'instant_funded_150k'
    if (sizeKey === '100k') return 'instant_funded_100k'
    if (sizeKey === '25k') return 'instant_funded_25k'
    return 'instant_funded_50k'
  }
  if (billingStyle === 'activation') {
    return sizeKey === '150k' ? 'activation_150k' : sizeKey === '100k' ? 'activation_100k' : 'activation_50k'
  }
  if (sizeKey === '150k') return 'standard_150k'
  if (sizeKey === '100k') return 'standard_100k'
  if (sizeKey === '25k') return 'standard_25k'
  return 'standard_50k'
}

export function getProductName(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant'
): string {
  const product = getProductBySize(sizeKey, billingStyle)
  return product.name
}
