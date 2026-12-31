import {randomBytes} from 'node:crypto'
const env = process.env as Record<string, string | undefined>
env.NODE_ENV = env.NODE_ENV || 'test'

env.SKIP_INTEGRATION = env.SKIP_INTEGRATION || '1'

env.ACTIVATION_SECRET = randomBytes(32).toString('hex')
env.JWT_SECRET = randomBytes(32).toString('hex')
env.CRON_SECRET = randomBytes(32).toString('hex')
env.NEXTAUTH_SECRET = randomBytes(32).toString('hex')

env.ANTHROPIC_API_KEY = randomBytes(32).toString('hex')
