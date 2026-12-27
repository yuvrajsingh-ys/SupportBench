-- SupportBench v1: dense (vector-only) search. Returns the closest chunks by cosine similarity.
create or replace function public.match_doc_chunks(query_embedding vector(384), match_count int default 5)
returns table (id bigint, doc_title text, doc_url text, section text, chunk_index int, content text, similarity float)
language sql stable
set search_path = public, extensions
as $$
  select c.id, c.doc_title, c.doc_url, c.section, c.chunk_index, c.content,
         1 - (c.embedding <=> query_embedding) as similarity
  from public.doc_chunks c
  where c.embedding is not null
  order by c.embedding <=> query_embedding
  limit least(greatest(match_count, 1), 20);
$$;
revoke all on function public.match_doc_chunks(vector, int) from public, anon, authenticated;
grant execute on function public.match_doc_chunks(vector, int) to service_role;
