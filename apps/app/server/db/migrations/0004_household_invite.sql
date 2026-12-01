CREATE TABLE "household_invite" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"created_by_person_id" uuid NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by_person_id" uuid,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "household_invite_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "household_invite_email_check" CHECK (char_length("household_invite"."email") <= 254 AND "household_invite"."email" = lower(btrim("household_invite"."email"))),
	CONSTRAINT "household_invite_token_hash_check" CHECK ("household_invite"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "household_invite_final_check" CHECK (NOT ("household_invite"."accepted_at" IS NOT NULL AND "household_invite"."revoked_at" IS NOT NULL)),
	CONSTRAINT "household_invite_accepted_by_check" CHECK ("household_invite"."accepted_by_person_id" IS NULL OR "household_invite"."accepted_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "household_invite" ADD CONSTRAINT "household_invite_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_invite" ADD CONSTRAINT "household_invite_created_by_person_id_fkey" FOREIGN KEY ("created_by_person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_invite" ADD CONSTRAINT "household_invite_accepted_by_person_id_fkey" FOREIGN KEY ("accepted_by_person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "household_invite_one_open_key" ON "household_invite" USING btree ("household_id") WHERE "household_invite"."accepted_at" IS NULL AND "household_invite"."revoked_at" IS NULL;