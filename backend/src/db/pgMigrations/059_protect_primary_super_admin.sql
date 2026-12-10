-- Keep the designated recovery administrator available for system access.
CREATE OR REPLACE FUNCTION prevent_primary_super_admin_mutation()
RETURNS trigger AS $$
BEGIN
  IF lower(COALESCE(OLD.email, '')) = 'superadmin@bfa.com' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'The primary Super Admin account cannot be deleted.';
    END IF;
    IF TG_OP = 'UPDATE' AND (
      lower(COALESCE(NEW.email, '')) <> 'superadmin@bfa.com'
      OR COALESCE(NEW.role, '') <> 'SUPER_ADMIN'
      OR COALESCE(NEW.status, '') <> 'ACTIVE'
    ) THEN
      RAISE EXCEPTION 'The primary Super Admin account cannot be renamed, downgraded, or deactivated.';
    END IF;
  END IF;
  -- A DELETE trigger must return OLD to allow non-protected accounts to be
  -- deleted; returning NEW would silently suppress every delete operation.
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS protect_primary_super_admin ON users;
CREATE TRIGGER protect_primary_super_admin
BEFORE UPDATE OR DELETE ON users
FOR EACH ROW EXECUTE FUNCTION prevent_primary_super_admin_mutation();
