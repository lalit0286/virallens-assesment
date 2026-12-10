-- Users can only see their own account row. Login has to find a row by email
-- before we know who the user is, so it goes through one narrow SECURITY DEFINER
-- function instead of giving the app role a read on the whole table.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;

CREATE POLICY self_access ON users
  USING (id = NULLIF(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY self_signup ON users FOR INSERT WITH CHECK (true);

CREATE FUNCTION auth_lookup(p_email text)
RETURNS TABLE (id uuid, password_hash text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT id, password_hash FROM users WHERE email = lower(p_email)
$$;
