import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { getUserByEmail, createUser as dbCreateUser } from './db'
import * as volumetrica from './volumetrica'

/** Validate configuration when authentication is used, including in development. */
function signingKey(): string {
  const secret = process.env.JWT_SECRET
  if (!secret || secret.trim().length < 32) {
    throw new Error('JWT_SECRET requires at least 32 characters of generated entropy')
  }
  return secret
}

const BCRYPT_ROUNDS = 12
const TOKEN_EXPIRY = '7d'

interface TokenPayload {
  userId: string
  email: string
  isAdmin?: boolean
  emailVerified?: boolean
  iat?: number
  exp?: number
}

interface AuthResult {
  user: {
    id: string
    email: string
    name: string
    surname: string
    isAdmin?: boolean

    staffRole?: string | null
  }
  token: string
}

export async function hashPassword(password: string): Promise<string> {
  if (!password || password.length < 8) {
    throw new Error('Password must be at least 8 characters')
  }
  return bcrypt.hash(password, BCRYPT_ROUNDS)
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  if (!password || !hash) return false
  return bcrypt.compare(password, hash)
}

export function createToken(payload: Omit<TokenPayload, 'iat' | 'exp'>): string {
  return jwt.sign(payload, signingKey(), { expiresIn: TOKEN_EXPIRY })
}

export function verifyToken(token: string): TokenPayload | null {
  if (!token) return null

  try {

    const decoded = jwt.verify(token, signingKey(), { algorithms: ['HS256'] }) as TokenPayload
    return decoded
  } catch (error) {

    return null
  }
}

export async function registerUser(data: {
  email: string
  password: string
  name: string
  surname: string
  phone?: string
  country?: string
  address?: string
  city?: string
  state?: string
  postalCode?: string
  traderAgreementAccepted?: boolean
  traderAgreementAcceptedAt?: string
  traderAgreementIpAddress?: string
  traderAgreementVersion?: string
}): Promise<AuthResult['user']> {

  if (!data.email || !data.password || !data.name || !data.surname) {
    throw new Error('Missing required fields')
  }

  if (data.password.length < 8) {
    throw new Error('Password must be at least 8 characters')
  }

  const email = data.email.toLowerCase().trim()

  const existing = await getUserByEmail(email)
  if (existing) {
    throw new Error('Email already registered')
  }

  const passwordHash = await hashPassword(data.password)

  let volumetricaUserId: string | undefined
  let volumetricaPassword: string | undefined
  try {

    const volResult = await volumetrica.getOrCreateUser({
      email: email,
      name: data.name.trim(),
      surname: data.surname.trim(),
      mobilePhone: data.phone?.trim() || undefined,
      country: data.country?.trim() || undefined,
    })
    if (volResult.success && volResult.data) {
      volumetricaUserId = volResult.data.userId
      volumetricaPassword = volResult.data.password
    } else {
      console.error('Volumetrica user creation failed:', volResult.message, volResult.details)
    }
  } catch (err) {
    console.error('Volumetrica user creation error:', err)

  }

  const user = await dbCreateUser({
    email,
    passwordHash,
    name: data.name.trim(),
    surname: data.surname.trim(),
    phone: data.phone?.trim(),
    country: data.country?.trim(),
    address: data.address?.trim(),
    city: data.city?.trim(),
    state: data.state?.trim(),
    postalCode: data.postalCode?.trim(),
    volumetricaUserId,
    volumetricaPassword,
    isAdmin: false,
    traderAgreementAccepted: data.traderAgreementAccepted,
    traderAgreementAcceptedAt: data.traderAgreementAcceptedAt,
    traderAgreementIpAddress: data.traderAgreementIpAddress,
    traderAgreementVersion: data.traderAgreementVersion,
  })

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    surname: user.surname,
    isAdmin: user.isAdmin,
  }
}

export async function loginUser(email: string, password: string): Promise<AuthResult> {
  if (!email || !password) {
    throw new Error('Email and password required')
  }

  const normalizedEmail = email.toLowerCase().trim()

  const adminEmail = process.env.ADMIN_EMAIL
  const adminPassword = process.env.ADMIN_PASSWORD

  if (adminEmail && adminPassword && normalizedEmail === adminEmail.toLowerCase()) {
    let adminUser = await getUserByEmail(normalizedEmail)
    if (!adminUser) {
      const passwordHash = await hashPassword(adminPassword)
      adminUser = await dbCreateUser({
        email: adminEmail.toLowerCase(),
        passwordHash,
        name: 'Admin',
        surname: 'User',
        isAdmin: true,
      })
      console.log('Admin user created from environment variables')
    }
  }

  const user = await getUserByEmail(normalizedEmail)
  if (!user) {

    throw new Error('Invalid email or password')
  }

  const valid = await verifyPassword(password, user.passwordHash)
  if (!valid) {
    throw new Error('Invalid email or password')
  }

  const token = createToken({
    userId: user.id,
    email: user.email,
    isAdmin: user.isAdmin,
    emailVerified: user.emailVerified || false,
  })

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      surname: user.surname,
      isAdmin: user.isAdmin,

      staffRole: user.staffRole ?? null,
    },
    token
  }
}

