CREATE TABLE "plan_fit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"doc" jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_fit_person_id_key" UNIQUE("person_id"),
	CONSTRAINT "plan_fit_rev_check" CHECK ("plan_fit"."rev" >= 0),
	CONSTRAINT "plan_fit_doc_check" CHECK (jsonb_typeof("plan_fit"."doc") = 'object')
);
--> statement-breakpoint
ALTER TABLE "plan_fit" ADD CONSTRAINT "plan_fit_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;