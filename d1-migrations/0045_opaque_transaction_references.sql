-- Replace sequential and prefixed transaction references with opaque random references.
UPDATE transactions
SET reference = lower(hex(randomblob(32)));

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_reference_unique
  ON transactions(reference);

DROP TRIGGER IF EXISTS trg_deposit_confirm_credit;

CREATE TRIGGER trg_deposit_confirm_credit
AFTER UPDATE OF status ON deposits
WHEN OLD.status = 'pending' AND NEW.status = 'confirmed'
BEGIN
  INSERT OR IGNORE INTO wallets (user_id, currency, available, reserved, locked_balance)
  VALUES (NEW.user_id, 'USD', 0, 0, 0);

  INSERT OR IGNORE INTO wallet_ledger
    (user_id, currency, entry_type, amount, source_type, source_id, created_by)
  VALUES
    (NEW.user_id, 'USD', 'credit', NEW.credited_usd, 'deposit', NEW.id, NEW.reviewed_by);

  UPDATE wallets
  SET available = available + NEW.credited_usd
  WHERE user_id = NEW.user_id AND currency = 'USD' AND changes() = 1;

  INSERT INTO transactions (user_id, type, amount, currency, method, status, reference, tx_hash)
  SELECT NEW.user_id, 'deposit', NEW.amount, NEW.currency, NEW.method, 'completed',
    lower(hex(randomblob(32))), NEW.tx_hash
  WHERE changes() = 1;

  INSERT INTO admin_audit_logs (admin_user_id, action, entity_type, entity_id, details_json)
  SELECT NEW.reviewed_by, 'deposit.approve', 'deposit', CAST(NEW.id AS TEXT),
    json_object('credited_usd', NEW.credited_usd, 'amount', NEW.amount, 'currency', NEW.currency, 'network', NEW.network)
  WHERE changes() = 1;
END;

DROP TRIGGER IF EXISTS admin_balance_apply;

CREATE TRIGGER admin_balance_apply AFTER INSERT ON admin_balance_adjustments BEGIN
  UPDATE wallets SET available=round(available+NEW.amount,2) WHERE user_id=NEW.user_id AND currency='USD';
  INSERT INTO transactions(user_id,type,amount,currency,method,status,reference)
    VALUES(NEW.user_id,'balance_adjustment',NEW.amount,'USD','account_adjustment','completed',lower(hex(randomblob(32))));
END;
