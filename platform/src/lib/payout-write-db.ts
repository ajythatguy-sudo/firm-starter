import {
  createClient,
  type VercelClient,
} from '@vercel/postgres'
import type {
  QueryResult,
  QueryResultRow,
} from '@neondatabase/serverless'

export async function connectPayoutWriteClient(): Promise<VercelClient> {
  const client = createClient()
  try {
    await client.connect()
    return client
  } catch (error) {
    await client.end().catch(() => undefined)
    throw error
  }
}

export async function payoutReadWriteQuery<
  Row extends QueryResultRow = QueryResultRow,
>(
  text: string,
  values: any[] = [],
): Promise<QueryResult<Row>> {
  const client = await connectPayoutWriteClient()
  let transactionOpen = false
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE')
    transactionOpen = true
    const result = await client.query<Row>(text, values)
    await client.query('COMMIT')
    transactionOpen = false
    return result
  } catch (error) {
    if (transactionOpen) {
      await client.query('ROLLBACK').catch(() => undefined)
    }
    throw error
  } finally {
    await client.end().catch(() => undefined)
  }
}
