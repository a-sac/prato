CREATE TABLE "household_context" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"doc" jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "household_context_household_id_key" UNIQUE("household_id"),
	CONSTRAINT "household_context_rev_check" CHECK ("household_context"."rev" >= 0),
	CONSTRAINT "household_context_doc_check" CHECK (jsonb_typeof("household_context"."doc") = 'object')
);
--> statement-breakpoint
CREATE TABLE "person_context" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"doc" jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_context_person_id_key" UNIQUE("person_id"),
	CONSTRAINT "person_context_rev_check" CHECK ("person_context"."rev" >= 0),
	CONSTRAINT "person_context_doc_check" CHECK (jsonb_typeof("person_context"."doc") = 'object')
);
--> statement-breakpoint
ALTER TABLE "household_context" ADD CONSTRAINT "household_context_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_context" ADD CONSTRAINT "person_context_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;