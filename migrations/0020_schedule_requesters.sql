-- phase: expand
-- Who scheduled a publish (plan card 34, SRC-04). The shared scheduler's jobs (blog_schedule_jobs, openvibe-publishing)
-- carry no person, so a due publish used to be receipted as the Blog service. One row per job a person scheduled; the
-- receipt of that job's publish names them. A repeat of the same schedule keeps the first person. An account deletion
-- clears scheduled_by (the job still runs, receipted as the service); a job with no row is receipted as before.
CREATE TABLE IF NOT EXISTS blog_schedule_requesters (
    job_id text PRIMARY KEY,
    scheduled_by text,
    created_at bigint NOT NULL
);
