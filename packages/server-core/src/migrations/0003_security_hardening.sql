-- A PIN names one waiting TV. Lapsed and duplicate pending PINs are closed first; those TVs ask for a new one.
UPDATE pairing_sessions SET status = 'expired'
 WHERE status = 'pending'
   AND (expires_at <= NOW() OR pin_lookup IN (
     SELECT pin_lookup FROM pairing_sessions WHERE status = 'pending' GROUP BY pin_lookup HAVING COUNT(*) > 1
   ));

CREATE UNIQUE INDEX IF NOT EXISTS pairing_sessions_pending_pin
  ON pairing_sessions (pin_lookup) WHERE status = 'pending';

-- Shown to the approving phone, to compare with the new phone's screen. Cleared once the request is answered or expires.
ALTER TABLE phone_join_requests ADD COLUMN IF NOT EXISTS short_code TEXT;
