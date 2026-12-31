export const Z_LAYERS = {

  TERMS_UPDATE: 1000,

  ACCOUNT_AGREEMENT: 1200,

  ACTIVATION: 1300,

  PAYOUT_TOS: 1100,
} as const

export type ZLayer = typeof Z_LAYERS[keyof typeof Z_LAYERS]
