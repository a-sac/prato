CREATE TABLE "plan_rules_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"based_on" integer,
	"source" text NOT NULL,
	"effective_from" date,
	"activated_at" timestamp with time zone,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_rules_version_person_version_key" UNIQUE("person_id","version"),
	CONSTRAINT "plan_rules_version_version_check" CHECK ("plan_rules_version"."version" >= 1),
	CONSTRAINT "plan_rules_version_status_check" CHECK ("plan_rules_version"."status" IN ('draft', 'active', 'superseded')),
	CONSTRAINT "plan_rules_version_source_check" CHECK ("plan_rules_version"."source" IN ('pdf', 'images', 'manual', 'claude')),
	CONSTRAINT "plan_rules_version_active_check" CHECK ("plan_rules_version"."status" <> 'active' OR ("plan_rules_version"."activated_at" IS NOT NULL AND "plan_rules_version"."effective_from" IS NOT NULL)),
	CONSTRAINT "plan_rules_version_draft_check" CHECK ("plan_rules_version"."status" <> 'draft' OR "plan_rules_version"."activated_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "plan_rules_version" ADD CONSTRAINT "plan_rules_version_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_rules_version_one_draft_key" ON "plan_rules_version" USING btree ("person_id") WHERE "plan_rules_version"."status" = 'draft';--> statement-breakpoint
CREATE UNIQUE INDEX "plan_rules_version_one_active_key" ON "plan_rules_version" USING btree ("person_id") WHERE "plan_rules_version"."status" = 'active';