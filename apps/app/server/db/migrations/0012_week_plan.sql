CREATE TABLE "week_plan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"start" date NOT NULL,
	"doc" jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "week_plan_household_start_key" UNIQUE("household_id","start"),
	CONSTRAINT "week_plan_rev_check" CHECK ("week_plan"."rev" >= 0),
	CONSTRAINT "week_plan_doc_check" CHECK (jsonb_typeof("week_plan"."doc") = 'object')
);
--> statement-breakpoint
CREATE TABLE "week_plan_person" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"week_plan_id" uuid NOT NULL,
	"doc" jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "week_plan_person_week_person_key" UNIQUE("week_plan_id","person_id"),
	CONSTRAINT "week_plan_person_rev_check" CHECK ("week_plan_person"."rev" >= 0),
	CONSTRAINT "week_plan_person_doc_check" CHECK (jsonb_typeof("week_plan_person"."doc") = 'object')
);
--> statement-breakpoint
ALTER TABLE "week_plan" ADD CONSTRAINT "week_plan_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "week_plan_person" ADD CONSTRAINT "week_plan_person_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "week_plan_person" ADD CONSTRAINT "week_plan_person_week_plan_id_fkey" FOREIGN KEY ("week_plan_id") REFERENCES "public"."week_plan"("id") ON DELETE cascade ON UPDATE no action;