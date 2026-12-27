create extension if not exists vector with schema extensions;

create table public.doc_chunks (
  id bigint generated always as identity primary key,
  doc_title text not null,
  doc_url text not null,
  section text,
  chunk_index int not null default 0,
  content text not null,
  token_count int,
  embedding extensions.vector(384),
  fts tsvector generated always as (to_tsvector('english', coalesce(section,'') || ' ' || content)) stored,
  indexed_at timestamptz not null default now()
);

comment on table public.doc_chunks is 'SupportBench: Mattermost End-user guide chunks (CC BY-NC-SA 3.0, credit Mattermost). embedding = gte-small, 384 dims.';

create index doc_chunks_embedding_idx on public.doc_chunks using hnsw (embedding extensions.vector_cosine_ops);
create index doc_chunks_fts_idx on public.doc_chunks using gin (fts);
create index doc_chunks_doc_url_idx on public.doc_chunks (doc_url);

alter table public.doc_chunks enable row level security;
