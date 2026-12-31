export const WC_PAYOUT_RISK_RESET_V2_FUNCTION_BODY = `
  DECLARE
    wc_account BOOLEAN := FALSE;
    funded_account BOOLEAN := FALSE;
  BEGIN
    SELECT LOWER(COALESCE(account.provider, '')) = 'wealthcharts',
           account.account_type = 'funded'
      INTO wc_account, funded_account
      FROM public.accounts AS account
     WHERE account.id = NEW.account_id;
    IF TG_OP = 'INSERT' THEN
      IF COALESCE(wc_account, FALSE) THEN
        NEW.wc_risk_reset_contract_version := 2;
        NEW.wc_risk_reset_status := 'v2_pending';

        NEW.wc_equity_reset_status := CASE
          WHEN COALESCE(funded_account, FALSE) THEN 'v2_pending'
          ELSE NULL
        END;
      ELSE

        NEW.wc_risk_reset_contract_version := NULL;
        NEW.wc_risk_reset_status := NULL;
        NEW.wc_equity_reset_status := NULL;
      END IF;
    ELSE
      IF OLD.wc_risk_reset_contract_version = 2
         AND NEW.wc_risk_reset_contract_version IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          MESSAGE = 'WC payout risk-reset v2 contract cannot be downgraded';
      END IF;
      IF NEW.wc_risk_reset_contract_version = 2
         AND (
           NOT COALESCE(wc_account, FALSE)
           OR NEW.wc_risk_reset_status IS NULL
           OR LEFT(NEW.wc_risk_reset_status, 3) <> 'v2_'
           OR (
             COALESCE(funded_account, FALSE)
             AND (
               NEW.wc_equity_reset_status IS NULL
               OR LEFT(NEW.wc_equity_reset_status, 3) <> 'v2_'
             )
           )
           OR (
             NOT COALESCE(funded_account, FALSE)
             AND NEW.wc_equity_reset_status IS NOT NULL
           )
         ) THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          MESSAGE = 'WC payout risk-reset v2 contract requires a canonical WealthCharts account and v2 state';
      END IF;
      IF LEFT(COALESCE(NEW.wc_risk_reset_status, ''), 3) = 'v2_'
         AND NEW.wc_risk_reset_contract_version IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          MESSAGE = 'WC payout risk-reset v2 state requires contract version 2';
      END IF;
      IF LEFT(COALESCE(NEW.wc_equity_reset_status, ''), 3) = 'v2_'
         AND NEW.wc_risk_reset_contract_version IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          MESSAGE = 'WC payout equity-reset v2 state requires contract version 2';
      END IF;
    END IF;
    RETURN NEW;
  END
`

export const WC_PAYOUT_RISK_RESET_V2_ADMISSION_SQL = `
  CREATE TABLE IF NOT EXISTS public.wc_payout_risk_reset_v2_control (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    admission_armed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    execution_armed_at TIMESTAMPTZ
  );
  ALTER TABLE public.wc_payout_risk_reset_v2_control
    ADD COLUMN IF NOT EXISTS execution_armed_at TIMESTAMPTZ;

  CREATE OR REPLACE FUNCTION public.enforce_wc_payout_risk_reset_v2()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $wc_v2_fence$
${WC_PAYOUT_RISK_RESET_V2_FUNCTION_BODY}
  $wc_v2_fence$;

  DROP TRIGGER IF EXISTS trg_payout_requests_wc_risk_reset_v2
    ON public.payout_requests;
  CREATE TRIGGER trg_payout_requests_wc_risk_reset_v2
    BEFORE INSERT OR UPDATE OF account_id,
      wc_risk_reset_contract_version, wc_risk_reset_status,
      wc_equity_reset_status
    ON public.payout_requests
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_wc_payout_risk_reset_v2();
  ALTER TABLE public.payout_requests
    ENABLE ALWAYS TRIGGER trg_payout_requests_wc_risk_reset_v2;
  INSERT INTO public.wc_payout_risk_reset_v2_control (singleton)
  VALUES (TRUE)
  ON CONFLICT (singleton) DO NOTHING;
`
