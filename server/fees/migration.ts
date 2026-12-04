import type { Pool } from "pg";
import { DEFAULT_FEE_COMPONENTS, DEFAULT_FEE_TERMS, OVERDRAFT_FEE_TERMS } from "../../shared/fees";
import { initializeAccountHistory } from "../account-history";

export async function initializeFeeTables(pool: Pool) {
  // New enum values must commit before they can be used in ledger inserts.
  await pool.query("ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'fee'");
  await pool.query("ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'fee_refund'");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(7429, 1)");
    await client.query("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS display_name TEXT");
    await client.query("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS ownership_structure TEXT");
    await client.query("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS maintenance_fee_exempt BOOLEAN NOT NULL DEFAULT FALSE");
    await client.query(`
      CREATE TABLE IF NOT EXISTS fee_schedules (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL, version INTEGER NOT NULL UNIQUE,
        currency TEXT NOT NULL DEFAULT 'CAD',
        components JSONB NOT NULL CHECK (jsonb_array_length(components) >= 1),
        total NUMERIC(14,2) NOT NULL CHECK (total >= 0), terms TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE fee_schedules DROP CONSTRAINT IF EXISTS fee_schedules_components_check;
      ALTER TABLE fee_schedules ADD CONSTRAINT fee_schedules_components_check CHECK (jsonb_array_length(components) >= 1);
      ALTER TABLE fee_schedules DROP CONSTRAINT IF EXISTS fee_schedules_currency_check;
      ALTER TABLE fee_schedules ADD CONSTRAINT fee_schedules_currency_check CHECK (currency IN ('CAD','USD','GBP','EUR','CHF','AUD'));
      ALTER TABLE fee_schedules DROP CONSTRAINT IF EXISTS fee_schedules_total_check;
      ALTER TABLE fee_schedules ADD CONSTRAINT fee_schedules_total_check CHECK (total >= 0);
      ALTER TABLE fee_schedules ADD COLUMN IF NOT EXISTS fee_category TEXT NOT NULL DEFAULT 'maintenance';
      ALTER TABLE fee_schedules ADD COLUMN IF NOT EXISTS billing_frequency TEXT NOT NULL DEFAULT 'monthly';
      ALTER TABLE fee_schedules ADD COLUMN IF NOT EXISTS waive_if_balance_above NUMERIC(14,2);
      ALTER TABLE fee_schedules ADD COLUMN IF NOT EXISTS grace_period_cycles INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE IF NOT EXISTS fee_enrollments (
        id SERIAL PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
        user_id INTEGER NOT NULL REFERENCES users(id), schedule_id INTEGER NOT NULL REFERENCES fee_schedules(id),
        state TEXT NOT NULL DEFAULT 'offered' CHECK (state IN ('offered','active','paused','ended')),
        first_charge_date TEXT NOT NULL, next_period INTEGER NOT NULL DEFAULT 0 CHECK (next_period >= 0),
        accepted_at TIMESTAMPTZ, accepted_by INTEGER REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK (state NOT IN ('active','paused') OR (accepted_at IS NOT NULL AND accepted_by = user_id))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS fee_enrollments_current_idx ON fee_enrollments(account_id) WHERE state <> 'ended';
      CREATE TABLE IF NOT EXISTS fee_assessments (
        id SERIAL PRIMARY KEY, enrollment_id INTEGER REFERENCES fee_enrollments(id),
        account_id INTEGER NOT NULL REFERENCES accounts(id), period INTEGER NOT NULL CHECK (period >= 0),
        due_date TEXT NOT NULL, components JSONB NOT NULL, total NUMERIC(14,2) NOT NULL CHECK (total >= 0),
        status TEXT NOT NULL CHECK (status IN ('paid','unpaid','skipped','refunded','waived')),
        reason TEXT, transaction_id INTEGER UNIQUE REFERENCES transactions(id),
        refund_transaction_id INTEGER UNIQUE REFERENCES transactions(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (enrollment_id, period),
        CHECK (status NOT IN ('paid','refunded') OR transaction_id IS NOT NULL),
        CHECK (status <> 'refunded' OR refund_transaction_id IS NOT NULL)
      );
      ALTER TABLE fee_assessments DROP CONSTRAINT IF EXISTS fee_assessments_total_check;
      ALTER TABLE fee_assessments ADD CONSTRAINT fee_assessments_total_check CHECK (total >= 0);
      CREATE TABLE IF NOT EXISTS fee_audit (
        id SERIAL PRIMARY KEY, enrollment_id INTEGER REFERENCES fee_enrollments(id),
        assessment_id INTEGER REFERENCES fee_assessments(id), actor TEXT NOT NULL, action TEXT NOT NULL,
        detail JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS fee_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1), enabled BOOLEAN NOT NULL DEFAULT FALSE,
        time_zone TEXT NOT NULL DEFAULT 'America/Toronto' CHECK (time_zone = 'America/Toronto')
      );
      INSERT INTO fee_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
      ALTER TABLE fee_settings ADD COLUMN IF NOT EXISTS enforce_all_accounts BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE fee_settings ADD COLUMN IF NOT EXISTS allow_overdraft BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE fee_settings ADD COLUMN IF NOT EXISTS auto_enroll_new_accounts BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE fee_settings ADD COLUMN IF NOT EXISTS charge_on_opening_day BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE fee_settings ADD COLUMN IF NOT EXISTS default_schedule_id INTEGER REFERENCES fee_schedules(id);
      ALTER TABLE fee_settings ADD COLUMN IF NOT EXISTS default_wire_fee NUMERIC(14,2);
      ALTER TABLE fee_settings ADD COLUMN IF NOT EXISTS default_setup_fee NUMERIC(14,2);
      ALTER TABLE fee_schedules ADD COLUMN IF NOT EXISTS funding TEXT NOT NULL DEFAULT 'cash_only'
        CHECK(funding IN ('cash_only','fee_overdraft'));

      CREATE TABLE IF NOT EXISTS management_contract_templates (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        contract_type TEXT NOT NULL DEFAULT 'discretionary_aum',
        account_type_filter TEXT NOT NULL DEFAULT 'ANY',
        ownership_structure_filter TEXT NOT NULL DEFAULT 'ANY',
        pricing_model TEXT NOT NULL DEFAULT 'greater_of_aum_or_min',
        billing_frequency TEXT NOT NULL DEFAULT 'annual',
        annual_minimum NUMERIC(14,2) NOT NULL CHECK (annual_minimum >= 0),
        annual_rate_percent NUMERIC(5,2) NOT NULL CHECK (annual_rate_percent >= 0 AND annual_rate_percent <= 100),
        funding TEXT NOT NULL DEFAULT 'fee_overdraft' CHECK (funding IN ('cash_only','fee_overdraft')),
        pricing_interaction TEXT NOT NULL DEFAULT 'additive' CHECK (pricing_interaction IN ('additive','replaces_monthly')),
        currency TEXT NOT NULL DEFAULT 'CAD' CHECK (currency IN ('CAD','USD','GBP','EUR','CHF','AUD')),
        terms TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS fee_structure_rules (
        id SERIAL PRIMARY KEY,
        rule_name TEXT NOT NULL,
        account_type TEXT NOT NULL DEFAULT 'ANY',
        ownership_structure TEXT NOT NULL DEFAULT 'ANY',
        schedule_id INTEGER REFERENCES fee_schedules(id) ON DELETE SET NULL,
        management_template_id INTEGER REFERENCES management_contract_templates(id) ON DELETE SET NULL,
        funding_override TEXT NOT NULL DEFAULT 'inherit' CHECK (funding_override IN ('inherit','cash_only','fee_overdraft')),
        exempt_by_default BOOLEAN NOT NULL DEFAULT FALSE,
        auto_offer_management BOOLEAN NOT NULL DEFAULT FALSE,
        waive_balance_threshold NUMERIC(14,2),
        grace_period_cycles INTEGER NOT NULL DEFAULT 0,
        wire_fee_amount NUMERIC(14,2),
        setup_fee_amount NUMERIC(14,2),
        priority INTEGER NOT NULL DEFAULT 10,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS management_contracts (
        id SERIAL PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
        user_id INTEGER NOT NULL REFERENCES users(id), opening_date TEXT NOT NULL,
        annual_minimum NUMERIC(14,2) NOT NULL CHECK(annual_minimum >= 0),
        annual_rate_percent NUMERIC(5,2) NOT NULL CHECK(annual_rate_percent >= 0 AND annual_rate_percent <= 100),
        terms TEXT NOT NULL, funding TEXT NOT NULL DEFAULT 'fee_overdraft',
        pricing_interaction TEXT NOT NULL DEFAULT 'additive',
        state TEXT NOT NULL DEFAULT 'offered' CHECK(state IN ('offered','active','paused','ended')),
        next_period INTEGER NOT NULL DEFAULT 0 CHECK(next_period >= 0),
        accepted_at TIMESTAMPTZ, accepted_by INTEGER REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK(state NOT IN ('active','paused') OR (accepted_at IS NOT NULL AND accepted_by=user_id))
      );
      ALTER TABLE management_contracts DROP CONSTRAINT IF EXISTS management_contracts_annual_minimum_check;
      ALTER TABLE management_contracts ADD CONSTRAINT management_contracts_annual_minimum_check CHECK (annual_minimum >= 0);
      ALTER TABLE management_contracts DROP CONSTRAINT IF EXISTS management_contracts_funding_check;
      ALTER TABLE management_contracts ADD CONSTRAINT management_contracts_funding_check CHECK (funding IN ('cash_only','fee_overdraft'));
      ALTER TABLE management_contracts DROP CONSTRAINT IF EXISTS management_contracts_pricing_interaction_check;
      ALTER TABLE management_contracts ADD CONSTRAINT management_contracts_pricing_interaction_check CHECK (pricing_interaction IN ('additive','replaces_monthly'));
      ALTER TABLE management_contracts ADD COLUMN IF NOT EXISTS contract_type TEXT NOT NULL DEFAULT 'discretionary_aum';
      ALTER TABLE management_contracts ADD COLUMN IF NOT EXISTS pricing_model TEXT NOT NULL DEFAULT 'greater_of_aum_or_min';
      ALTER TABLE management_contracts ADD COLUMN IF NOT EXISTS billing_frequency TEXT NOT NULL DEFAULT 'annual';
      ALTER TABLE management_contracts ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'CAD';
      ALTER TABLE management_contracts ADD COLUMN IF NOT EXISTS template_id INTEGER;

      CREATE UNIQUE INDEX IF NOT EXISTS management_current_idx ON management_contracts(account_id) WHERE state<>'ended';
      CREATE TABLE IF NOT EXISTS management_valuations (
        id SERIAL PRIMARY KEY, contract_id INTEGER NOT NULL REFERENCES management_contracts(id),
        period INTEGER NOT NULL CHECK(period >= 0), valuation_date TEXT NOT NULL,
        aum NUMERIC(14,2) NOT NULL CHECK(aum >= 0), evidence TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(contract_id,period)
      );
      ALTER TABLE fee_assessments ALTER COLUMN enrollment_id DROP NOT NULL;
      ALTER TABLE fee_assessments ADD COLUMN IF NOT EXISTS contract_id INTEGER REFERENCES management_contracts(id);
      ALTER TABLE fee_assessments ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'monthly';
      ALTER TABLE fee_assessments DROP CONSTRAINT IF EXISTS fee_assessments_kind_check;
      ALTER TABLE fee_assessments ADD CONSTRAINT fee_assessments_kind_check CHECK (kind IN ('monthly','management','custom'));
      ALTER TABLE fee_assessments ADD COLUMN IF NOT EXISTS funding TEXT NOT NULL DEFAULT 'cash_only' CHECK(funding IN ('cash_only','fee_overdraft'));
      ALTER TABLE fee_assessments ADD COLUMN IF NOT EXISTS calculation JSONB NOT NULL DEFAULT '{}';
      CREATE UNIQUE INDEX IF NOT EXISTS management_assessment_period_idx ON fee_assessments(contract_id,period) WHERE contract_id IS NOT NULL;
      ALTER TABLE fee_assessments DROP CONSTRAINT IF EXISTS fee_assessment_owner;
      ALTER TABLE fee_assessments ADD CONSTRAINT fee_assessment_owner CHECK(
        (kind='monthly' AND enrollment_id IS NOT NULL AND contract_id IS NULL) OR
        (kind='management' AND contract_id IS NOT NULL AND enrollment_id IS NULL) OR
        (kind='custom' AND enrollment_id IS NULL AND contract_id IS NULL));
      ALTER TABLE fee_audit ADD COLUMN IF NOT EXISTS contract_id INTEGER REFERENCES management_contracts(id);

      CREATE OR REPLACE FUNCTION protect_fee_immutable() RETURNS trigger AS $$
      BEGIN
        IF TG_OP='DELETE' AND current_setting('veritas.admin_delete', true) = 'on' THEN
          RETURN OLD;
        END IF;
        IF TG_OP='UPDATE' AND TG_TABLE_NAME='fee_schedules' AND current_setting('veritas.admin_schedule_edit', true) = 'on' THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'Fee schedules and audit entries are immutable';
      END;
      $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS fee_audit_immutable ON fee_audit;
      CREATE TRIGGER fee_audit_immutable BEFORE UPDATE OR DELETE ON fee_audit
        FOR EACH ROW EXECUTE FUNCTION protect_fee_immutable();
      DROP TRIGGER IF EXISTS fee_schedule_immutable ON fee_schedules;
      CREATE TRIGGER fee_schedule_immutable BEFORE UPDATE OR DELETE ON fee_schedules
        FOR EACH ROW EXECUTE FUNCTION protect_fee_immutable();
      DROP TRIGGER IF EXISTS management_valuation_immutable ON management_valuations;
      CREATE TRIGGER management_valuation_immutable BEFORE UPDATE OR DELETE ON management_valuations
        FOR EACH ROW EXECUTE FUNCTION protect_fee_immutable();
      CREATE OR REPLACE FUNCTION protect_management_terms() RETURNS trigger AS $$
      BEGIN
        IF TG_OP='DELETE' AND current_setting('veritas.admin_delete', true) = 'on' THEN
          RETURN OLD;
        END IF;
        IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Management contract history is immutable'; END IF;
        IF current_setting('veritas.admin_contract_edit', true) = 'on' THEN
          RETURN NEW;
        END IF;
        IF (NEW.account_id,NEW.user_id,NEW.opening_date,NEW.annual_minimum,NEW.annual_rate_percent,
            NEW.terms,NEW.funding,NEW.pricing_interaction,NEW.created_at) IS DISTINCT FROM
           (OLD.account_id,OLD.user_id,OLD.opening_date,OLD.annual_minimum,OLD.annual_rate_percent,
            OLD.terms,OLD.funding,OLD.pricing_interaction,OLD.created_at) THEN
          RAISE EXCEPTION 'Management contract terms are immutable';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS management_terms_immutable ON management_contracts;
      CREATE TRIGGER management_terms_immutable BEFORE UPDATE OR DELETE ON management_contracts
        FOR EACH ROW EXECUTE FUNCTION protect_management_terms();
    `);
    await client.query(`INSERT INTO fee_schedules (name,version,components,total,terms)
      SELECT $1,1,$2::jsonb,'363.64',$3 WHERE NOT EXISTS (SELECT 1 FROM fee_schedules)`,
    ["Monthly service plan", JSON.stringify(DEFAULT_FEE_COMPONENTS), DEFAULT_FEE_TERMS]);
    await client.query(`INSERT INTO fee_schedules (name,version,components,total,terms,funding)
      SELECT $1,COALESCE((SELECT MAX(version) FROM fee_schedules),0)+1,$2::jsonb,'363.64',$3,'fee_overdraft'
      WHERE NOT EXISTS (SELECT 1 FROM fee_schedules WHERE funding='fee_overdraft')`,
    ["Mandatory account maintenance plan", JSON.stringify(DEFAULT_FEE_COMPONENTS), OVERDRAFT_FEE_TERMS]);
    await client.query(`
      UPDATE fee_settings
      SET default_schedule_id = COALESCE(
        default_schedule_id,
        (SELECT id FROM fee_schedules WHERE funding='fee_overdraft' ORDER BY version DESC LIMIT 1),
        (SELECT id FROM fee_schedules ORDER BY version DESC LIMIT 1)
      )
      WHERE id = 1 AND default_schedule_id IS NULL
    `);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
  await initializeAccountHistory(pool);
}
