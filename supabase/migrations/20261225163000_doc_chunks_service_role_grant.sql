-- Applied by hand during indexing on Dec 25, 2026 (not recorded in the migration history).
-- Lets the Edge Functions (service role) read and write doc_chunks. anon and authenticated
-- still get no read/write access, and RLS stays on with no policies.
grant select, insert, update, delete on public.doc_chunks to service_role;
