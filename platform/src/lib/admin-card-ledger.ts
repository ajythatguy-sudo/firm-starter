export const ADMIN_CARD_CHARGE_SQL = `
  p.status = 'succeeded'
  AND p.amount > 0
  AND NOT EXISTS (
    SELECT 1
      FROM instasettle_orders crypto_order
     WHERE crypto_order.id = p.whop_payment_id
       AND LOWER(COALESCE(crypto_order.payment_method, '')) = 'crypto'
  )
  AND NOT (
    p.payment_type LIKE 'powerup_%'
    AND EXISTS (
      SELECT 1
        FROM instasettle_orders bundled_order
       WHERE bundled_order.authnet_ref_id = p.order_id
          OR bundled_order.id = p.order_id
    )
  )
`

export const ADMIN_PAYMENT_PT_DAY_SQL = `
  ((p.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'America/Los_Angeles')::date
`
