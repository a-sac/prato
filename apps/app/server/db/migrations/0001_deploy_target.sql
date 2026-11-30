CREATE TABLE "deploy_target" (
	"host_sha256" text PRIMARY KEY NOT NULL,
	"vercel_env" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deploy_target_host_sha256_check" CHECK ("deploy_target"."host_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "deploy_target_vercel_env_check" CHECK ("deploy_target"."vercel_env" IN ('production', 'preview'))
);
